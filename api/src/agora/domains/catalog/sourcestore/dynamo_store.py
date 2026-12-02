"""S3DynamoSourceStore — S3(콘텐츠) + DynamoDB(메타·버전·manifest·감사) 구현.

S3 레이아웃: {type}/{asset_id}/{semver}/_uploads/{ticket}/ 및 _snapshots/{id}/
DDB 키:
  버전 아이템   PK=ASSET#{asset_id}  SK=VER#{sort_key}
불변성: 파일별 VersionId·SHA-256과 manifest를 고정하고, upload_id가 일치하는
        STAGING 항목만 PUBLISHED로 확정. 클라이언트 PUT은 snapshot에 미발급.
"""
from __future__ import annotations

import hashlib
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

import boto3
import boto3.dynamodb.conditions
from botocore.config import Config as BotoConfig
from botocore.exceptions import ClientError
from ....shared.source_snapshot import (
    MANIFEST_NAME, SourceIntegrityError, read_verified, require_version, safe_path,
    validate_source_files,
)

from .bindings import get_binding
from .lifecycle import DynamoSourceLifecycle
from .models import (
    FileSpec,
    IncompleteUpload,
    Manifest,
    ManifestEntry,
    UploadTicket,
    VersionAlreadyExists,
    VersionNotFound,
    VersionRecord,
    VersionStatus,
)
from .semver import is_valid_semver, sort_key

_PRESIGN_TTL = 3600  # presigned URL 유효시간(초)


def _pk(asset_id: str) -> str:
    return f"ASSET#{asset_id}"


def _ver_sk(version: str) -> str:
    return f"VER#{sort_key(version)}"


class S3DynamoSourceStore:
    """SourceStorePort의 S3 + DynamoDB 구현체."""

    def __init__(self, *, bucket: str, table_name: str, region: str) -> None:
        self._bucket = bucket
        # SigV4 + regional endpoint 강제: presigned URL이 리전 엔드포인트로 서명돼야
        # 브라우저 PUT이 307 리다이렉트 없이 바로 성공해요(버킷이 글로벌 엔드포인트와
        # 다른 리전에 있을 때 발생). virtual addressing으로 path-style 이슈도 피해요.
        self._s3 = boto3.client(
            "s3",
            region_name=region,
            endpoint_url=f"https://s3.{region}.amazonaws.com",
            config=BotoConfig(signature_version="s3v4", s3={"addressing_style": "virtual"}),
        )
        self._table = boto3.resource("dynamodb", region_name=region).Table(table_name)
        self._lifecycle = DynamoSourceLifecycle(self._table, upload_ttl=_PRESIGN_TTL)

    def presign_upload(self, asset_id, asset_type, version, files, *, principal, meta=None):
        validate_source_files((f.path, f.size) for f in files)
        self._lifecycle.reserve_upload(principal, sum(f.size for f in files))
        with self._lifecycle.writer(asset_id, "presign") as token:
            ticket = self._presign_upload(
                asset_id, asset_type, version, files, principal=principal, meta=meta)
            self._lifecycle.note_upload_urls(asset_id, token)
            return ticket

    def _presign_upload(self, asset_id, asset_type, version, files, *, principal, meta=None):
        validate_source_files((f.path, f.size) for f in files)
        if not is_valid_semver(version):
            raise ValueError(f"invalid semver: {version!r}")
        # 이미 PUBLISHED면 거부
        existing = self._get_version_item(asset_id, version)
        if existing and existing["status"] != VersionStatus.STAGING.value:
            raise VersionAlreadyExists(f"{asset_id}@{version}")
        paths = [safe_path(f.path) for f in files]
        if not paths or len(paths) != len(set(paths)):
            raise ValueError("Upload requires unique source paths.")
        upload_id = uuid.uuid4().hex
        prefix = f"{asset_type}/{asset_id}/{version}/_uploads/{upload_id}/"
        new_item = {
            "PK": _pk(asset_id),
            "SK": _ver_sk(version),
            "asset_id": asset_id,
            "asset_type": asset_type,
            "version": version,
            "s3_prefix": prefix,
            "status": VersionStatus.STAGING.value,
            "upload_id": upload_id,
            "upload_principal": principal,
            "upload_prefix": prefix,
            "declared": {f.path: f.size for f in files},
            "published_by": "",
            "published_at": "",
            "catalog_meta": dict(meta) if meta else {},
        }
        try:
            self._table.put_item(
                Item=new_item,
                ConditionExpression=(
                    "attribute_not_exists(PK) OR (#s = :staging AND upload_id = :previous)"
                ),
                ExpressionAttributeNames={"#s": "status"},
                ExpressionAttributeValues={
                    ":staging": VersionStatus.STAGING.value,
                    ":previous": existing.get("upload_id", "") if existing else "",
                },
            )
        except ClientError as exc:
            if exc.response["Error"]["Code"] == "ConditionalCheckFailedException":
                raise VersionAlreadyExists(f"{asset_id}@{version}") from None
            raise
        urls = {
            f.path: self._s3.generate_presigned_url(
                "put_object",
                Params={"Bucket": self._bucket, "Key": f"{prefix}{f.path}", "ContentLength": f.size},
                ExpiresIn=_PRESIGN_TTL,
            )
            for f in files
        }
        return UploadTicket(
            asset_id=asset_id, version=version, upload_id=upload_id, urls=urls
        )

    # 계약 테스트가 "클라이언트의 S3 PUT"을 흉내 낼 때 쓰는 훅
    def _test_put_object(self, asset_id, version, path, content: bytes) -> None:
        item = self._get_version_item(asset_id, version)
        self._s3.put_object(
            Bucket=self._bucket, Key=f"{item['s3_prefix']}{path}", Body=content
        )

    def _get_version_item(self, asset_id, version) -> dict | None:
        resp = self._table.get_item(
            Key={"PK": _pk(asset_id), "SK": _ver_sk(version)}, ConsistentRead=True,
        )
        return resp.get("Item")

    def finalize_version(self, asset_id, version, upload_id, *, principal):
        item = self._get_version_item(asset_id, version)
        if (item is None or item.get("upload_id") != upload_id
                or item.get("upload_principal") != principal):
            raise VersionNotFound(f"{asset_id}@{version}")
        with self._lifecycle.writer(asset_id, "finalize"):
            return self._finalize_version(asset_id, version, upload_id, principal=principal)

    def _finalize_version(self, asset_id, version, upload_id, *, principal):
        item = self._get_version_item(asset_id, version)
        if (item is None or item.get("upload_id") != upload_id
                or item.get("upload_principal") != principal):
            raise VersionNotFound(f"{asset_id}@{version} (upload {upload_id})")
        if item["status"] != VersionStatus.STAGING.value:
            raise VersionAlreadyExists(f"{asset_id}@{version}")
        prefix = item["upload_prefix"]
        validate_source_files((path, int(size)) for path, size in item["declared"].items())
        # Every finalizer uses its own snapshot. A losing concurrent finalizer
        # cannot change the bytes selected by the winning conditional DDB update.
        snapshot_prefix = (
            f"{item['asset_type']}/{asset_id}/{version}/_snapshots/{uuid.uuid4().hex}/"
        )
        def snapshot_file(spec):
            path, size = spec
            safe_path(path)
            size = int(size)
            key = f"{prefix}{path}"
            try:
                obj = self._s3.get_object(Bucket=self._bucket, Key=key)
            except ClientError as e:
                if e.response["Error"]["Code"] in ("NoSuchKey", "404"):
                    raise IncompleteUpload(f"missing object: {path}") from None
                raise
            stream = obj["Body"]
            try:
                body = stream.read(size + 1)
            finally:
                stream.close()
            if len(body) != size:
                raise IncompleteUpload(f"size mismatch: {path}")
            written = self._s3.put_object(
                Bucket=self._bucket, Key=snapshot_prefix + path, Body=body,
                IfNoneMatch="*",
            )
            return ManifestEntry(
                path=path, size=len(body), sha256=hashlib.sha256(body).hexdigest(),
                version_id=require_version(written.get("VersionId")),
            )
        # Independent immutable snapshot objects can be transferred concurrently.
        # Keep buffering bounded for large files; publish the manifest/CAS only
        # after every declared file has been verified and written successfully.
        largest = max((int(size) for size in item["declared"].values()), default=1)
        workers = min(6, max(1, (8 * 1024 * 1024) // max(1, largest)))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            entries = list(pool.map(snapshot_file, item["declared"].items()))
        entries.sort(key=lambda e: e.path)
        manifest = Manifest(entries=tuple(entries))
        get_binding(item["asset_type"]).validate(manifest)
        manifest_write = self._s3.put_object(
            Bucket=self._bucket, Key=snapshot_prefix + MANIFEST_NAME,
            Body=manifest.snapshot_bytes(), ContentType="application/json", IfNoneMatch="*",
        )
        manifest_version = require_version(manifest_write.get("VersionId"))
        # 불변 확정: STAGING → PUBLISHED 조건부 전이 (이미 PUBLISHED면 실패)
        try:
            resp = self._table.update_item(
                Key={"PK": _pk(asset_id), "SK": _ver_sk(version)},
                UpdateExpression=(
                    "SET #s = :pub, manifest = :m, published_by = :p, published_at = :t, "
                    "s3_prefix = :prefix, manifest_version_id = :mv, manifest_sha256 = :mh"
                ),
                ConditionExpression=(
                    "#s = :staging AND upload_id = :upload AND upload_principal = :principal"
                ),
                ExpressionAttributeNames={"#s": "status"},
                ExpressionAttributeValues={
                    ":pub": VersionStatus.PUBLISHED.value,
                    ":staging": VersionStatus.STAGING.value,
                    ":m": [
                        {"path": e.path, "size": e.size, "sha256": e.sha256,
                         "version_id": e.version_id} for e in entries
                    ],
                    ":prefix": snapshot_prefix,
                    ":mv": manifest_version,
                    ":mh": manifest.sha256,
                    ":upload": upload_id,
                    ":principal": principal,
                    ":p": principal,
                    # 실제 확정 시각(UTC, 'Z' suffix). 감사·버전 이력 표시에 쓰여요.
                    ":t": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                },
                ReturnValues="ALL_NEW",
            )
        except ClientError as e:
            if e.response["Error"]["Code"] == "ConditionalCheckFailedException":
                raise VersionAlreadyExists(f"{asset_id}@{version}") from None
            raise
        return self._to_record(resp["Attributes"])

    def publish_files(
        self, asset_id, asset_type, version, files, *, principal, meta=None
    ):
        with self._lifecycle.writer(asset_id, "server-publish"):
            return self._publish_files(
                asset_id, asset_type, version, files, principal=principal, meta=meta)

    def _publish_files(
        self, asset_id, asset_type, version, files, *, principal, meta=None
    ):
        specs = [
            FileSpec(path=path, size=len(content))
            for path, content in files.items()
        ]
        ticket = self.presign_upload(
            asset_id,
            asset_type,
            version,
            specs,
            principal=principal,
            meta=meta,
        )
        item = self._get_version_item(asset_id, version)
        if item is None or item.get("upload_id") != ticket.upload_id:
            raise VersionNotFound(f"{asset_id}@{version}")
        prefix = item["upload_prefix"]
        for path, content in files.items():
            self._s3.put_object(
                Bucket=self._bucket,
                Key=f"{prefix}{path}",
                Body=content,
            )
        return self.finalize_version(
            asset_id, version, ticket.upload_id, principal=principal
        )

    def get_manifest(self, asset_id, version):
        item = self._get_version_item(asset_id, version)
        if (item is None or "manifest" not in item
                or item["status"] == VersionStatus.STAGING.value):
            raise VersionNotFound(f"{asset_id}@{version}")
        return self._manifest_from_item(item)

    def get_file_url(self, asset_id, version, path):
        item = self._get_version_item(asset_id, version)
        if item is None or item["status"] == VersionStatus.STAGING.value:
            raise VersionNotFound(f"{asset_id}@{version}")
        entry = self._manifest_from_item(item).get(path)
        if entry is None:
            raise VersionNotFound(f"{asset_id}@{version}:{path}")
        return self._s3.generate_presigned_url(
            "get_object",
            Params={
                "Bucket": self._bucket, "Key": f"{item['s3_prefix']}{path}",
                "VersionId": require_version(entry.version_id),
            },
            ExpiresIn=_PRESIGN_TTL,
        )

    def read_file(self, asset_id, version, path):
        item = self._get_version_item(asset_id, version)
        if item is None or item["status"] == VersionStatus.STAGING.value:
            raise VersionNotFound(f"{asset_id}@{version}")
        entry = self._manifest_from_item(item).get(path)
        if entry is None:
            raise VersionNotFound(f"{asset_id}@{version}:{path}")
        return self._read_entry(item, entry)

    def read_files(self, asset_id, version, paths):
        """Resolve one immutable manifest before parallel low-level S3 reads."""
        paths = list(paths)
        item = self._get_version_item(asset_id, version)
        if item is None or item["status"] == VersionStatus.STAGING.value:
            raise VersionNotFound(f"{asset_id}@{version}")
        manifest = self._manifest_from_item(item)
        validate_source_files((entry.path, entry.size) for entry in manifest.entries)
        entries = []
        for path in paths:
            entry = manifest.get(path)
            if entry is None:
                raise VersionNotFound(f"{asset_id}@{version}:{path}")
            entries.append(entry)
        if not entries:
            return {}
        largest = max(entry.size for entry in entries)
        workers = min(6, max(1, (8 * 1024 * 1024) // max(1, largest)))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            contents = list(pool.map(lambda entry: self._read_entry(item, entry), entries))
        return dict(zip(paths, contents))

    def _read_entry(self, item, entry):
        try:
            return read_verified(
                self._s3, bucket=self._bucket, key=f"{item['s3_prefix']}{entry.path}",
                entry={"size": entry.size, "sha256": entry.sha256, "version_id": entry.version_id},
            )
        except ClientError as e:
            if e.response["Error"]["Code"] in ("NoSuchKey", "404"):
                raise VersionNotFound(entry.path) from None
            raise

    def list_versions(self, asset_id):
        records = [
            self._to_record(item)
            for item in self._list_version_items(asset_id)
            if item["status"] != VersionStatus.STAGING.value
        ]
        return records

    def _list_version_items(self, asset_id: str) -> list[dict]:
        """상태와 무관하게 자산의 모든 버전 item을 페이지네이션해 읽어요.

        일반 목록은 STAGING을 숨기지만 완전 삭제는 실패한 업로드 잔재까지 지워야 해요.
        """
        condition = (
            boto3.dynamodb.conditions.Key("PK").eq(_pk(asset_id))
            & boto3.dynamodb.conditions.Key("SK").begins_with("VER#")
        )
        items: list[dict] = []
        exclusive_start_key = None
        while True:
            kwargs = {"KeyConditionExpression": condition}
            if exclusive_start_key:
                kwargs["ExclusiveStartKey"] = exclusive_start_key
            resp = self._table.query(**kwargs)
            items.extend(resp.get("Items", []))
            exclusive_start_key = resp.get("LastEvaluatedKey")
            if not exclusive_start_key:
                break
        items.sort(key=lambda item: sort_key(item["version"]))
        return items

    def deprecate_version(self, asset_id, version, *, principal):
        with self._lifecycle.writer(asset_id, "deprecate"):
            return self._deprecate_version(asset_id, version, principal=principal)

    def _deprecate_version(self, asset_id, version, *, principal):
        item = self._get_version_item(asset_id, version)
        if item is None or item["status"] == VersionStatus.STAGING.value:
            raise VersionNotFound(f"{asset_id}@{version}")
        self._table.update_item(
            Key={"PK": _pk(asset_id), "SK": _ver_sk(version)},
            UpdateExpression="SET #s = :dep",
            ExpressionAttributeNames={"#s": "status"},
            ExpressionAttributeValues={":dep": VersionStatus.DEPRECATED.value},
        )

    def rollback_version(self, asset_id, version, *, principal):
        with self._lifecycle.writer(asset_id, "rollback"):
            return self._rollback_version(asset_id, version, principal=principal)

    def _rollback_version(self, asset_id, version, *, principal):
        # 버전 아이템 삭제 → semver 재사용 가능. S3 객체는 noncurrent lifecycle가 정리.
        self._table.delete_item(Key={"PK": _pk(asset_id), "SK": _ver_sk(version)})

    def purge_asset(self, asset_id: str) -> dict:
        with self._lifecycle.purge(asset_id) as lease:
            remaining = self._lifecycle.remaining_upload_seconds(lease)
            if remaining:
                return {
                    "versions_deleted": 0, "s3_objects_deleted": 0,
                    "s3_errors": ["source_purge_waiting_for_upload_expiry"],
                    "purge_state": "WAITING_UPLOAD_EXPIRY", "retry_after_seconds": remaining,
                }
            result = self._purge_asset(asset_id)
            lease.completed = not result["s3_errors"]
            return result

    def _purge_asset(self, asset_id: str) -> dict:
        """Delete observed versions/markers; retain indexes when any object remains.

        Object Lock is never bypassed. Callers must quiesce source writers before
        complete purge; an empty final listing is not a transaction with S3 writes.
        """
        s3_deleted = 0
        versions_deleted = 0
        s3_errors: list[str] = []
        for item in self._list_version_items(asset_id):
            prefix = f"{item['asset_type']}/{asset_id}/{item['version']}/"
            failed = False
            try:
                markers = {}
                while True:
                    response = self._s3.list_object_versions(
                        Bucket=self._bucket, Prefix=prefix, **markers,
                    )
                    objects = [
                        {"Key": obj["Key"], "VersionId": obj["VersionId"]}
                        for obj in response.get("Versions", []) + response.get("DeleteMarkers", [])
                    ]
                    if objects:
                        deleted = self._s3.delete_objects(
                            Bucket=self._bucket, Delete={"Objects": objects, "Quiet": False},
                        )
                        confirmed = deleted.get("Deleted", [])
                        s3_deleted += len(confirmed)
                        errors = deleted.get("Errors", [])
                        if errors or len(confirmed) != len(objects):
                            failed = True
                            codes = sorted({entry.get("Code", "unknown") for entry in errors})
                            s3_errors.append(f"{prefix}: object deletion incomplete ({','.join(codes)})")
                    if not response.get("IsTruncated"):
                        break
                    next_markers = {
                        "KeyMarker": response.get("NextKeyMarker"),
                        "VersionIdMarker": response.get("NextVersionIdMarker"),
                    }
                    if not all(next_markers.values()) or next_markers == markers:
                        raise RuntimeError("Version listing pagination is incomplete.")
                    markers = next_markers
                remaining = self._s3.list_object_versions(
                    Bucket=self._bucket, Prefix=prefix, MaxKeys=1,
                )
                if remaining.get("Versions") or remaining.get("DeleteMarkers") or remaining.get("IsTruncated"):
                    failed = True
                    s3_errors.append(f"{prefix}: retained or concurrent source objects remain")
            except Exception as exc:
                failed = True
                s3_errors.append(f"{prefix}: {type(exc).__name__}")
            if failed:
                continue
            self._table.delete_item(Key={
                "PK": item.get("PK", _pk(asset_id)),
                "SK": item.get("SK", _ver_sk(item["version"])),
            })
            versions_deleted += 1
        return {"versions_deleted": versions_deleted,
                "s3_objects_deleted": s3_deleted, "s3_errors": s3_errors}

    @staticmethod
    def _manifest_from_item(item: dict, *, require_snapshot: bool = True) -> Manifest:
        manifest = Manifest(
            entries=tuple(
                ManifestEntry(path=e["path"], size=int(e["size"]), sha256=e["sha256"],
                              version_id=e.get("version_id"))
                for e in item.get("manifest", [])
            ),
            source_prefix=item["s3_prefix"],
            version_id=item.get("manifest_version_id", ""),
        )
        if require_snapshot and (
            not manifest.version_id or item.get("manifest_sha256") != manifest.sha256
        ):
            raise SourceIntegrityError("Legacy or inconsistent source requires republishing.")
        return manifest

    def _to_record(self, item: dict) -> VersionRecord:
        return VersionRecord(
            asset_id=item["asset_id"],
            version=item["version"],
            asset_type=item["asset_type"],
            s3_prefix=item["s3_prefix"],
            status=VersionStatus(item["status"]),
            manifest=self._manifest_from_item(item, require_snapshot=False),
            published_by=item.get("published_by", ""),
            published_at=item.get("published_at", ""),
            meta=dict(item.get("catalog_meta", {})),
        )
