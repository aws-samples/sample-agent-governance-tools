"""Source capability and manifest regressions without AWS calls."""
import copy
from contextlib import nullcontext
import hashlib
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock
from types import SimpleNamespace

from botocore.exceptions import ClientError

from agora.domains.catalog.sourcestore.dynamo_store import S3DynamoSourceStore
from agora.domains.catalog.sourcestore.models import (
    FileSpec, IncompleteUpload, VersionAlreadyExists, VersionNotFound,
)
from agora.domains.runtime.deploy.models import DeployJob, DeployPhase, SourceRef
from agora.shared.source_snapshot import (
    MANIFEST_NAME, SourceIntegrityError, download_snapshot, encode_manifest, parse_source_prefix,
)


def failure(code):
    return ClientError({"Error": {"Code": code, "Message": code}}, "fixture")


class VersionedS3:
    def __init__(self):
        self.objects = {}
        self.latest = {}
        self.urls = []
        self.reads = []
        self.listed_prefixes = []

    def put_object(self, *, Bucket, Key, Body, IfNoneMatch=None, **kwargs):
        if IfNoneMatch == "*" and Key in self.latest:
            raise failure("PreconditionFailed")
        version = str(len(self.objects) + 1)
        self.objects[Key, version] = bytes(Body)
        self.latest[Key] = version
        return {"VersionId": version}

    def get_object(self, *, Bucket, Key, VersionId=None):
        self.reads.append((Key, VersionId))
        version = VersionId or self.latest.get(Key)
        if (Key, version) not in self.objects:
            raise failure("NoSuchKey")
        return {"Body": io.BytesIO(self.objects[Key, version]), "VersionId": version}

    def generate_presigned_url(self, operation, *, Params, ExpiresIn):
        self.urls.append((operation, Params, ExpiresIn))
        return "https://fixture.invalid/synthetic-capability"

    def list_objects_v2(self, *, Bucket, Prefix):
        self.listed_prefixes.append(Prefix)
        return {"Contents": [{"Key": k} for k in self.latest if k.startswith(Prefix)]}

    def delete_objects(self, *, Bucket, Delete):
        for entry in Delete["Objects"]:
            key = entry["Key"]
            version = entry.get("VersionId")
            if version:
                self.objects.pop((key, version), None)
            if not version or self.latest.get(key) == version:
                self.latest.pop(key, None)
        return {"Deleted": Delete["Objects"]}

    def list_object_versions(self, *, Bucket, Prefix, MaxKeys=None):
        self.listed_prefixes.append(Prefix)
        return {"Versions": [
            {"Key": key, "VersionId": version}
            for key, version in self.objects if key.startswith(Prefix)
        ], "IsTruncated": False}


class VersionTable:
    def __init__(self):
        self.item = None
        self.before_update = None
        self.before_put = None

    def get_item(self, **kwargs):
        return {"Item": copy.deepcopy(self.item)} if self.item else {}

    def put_item(self, *, Item, ConditionExpression, ExpressionAttributeValues, **kwargs):
        if self.before_put:
            callback, self.before_put = self.before_put, None
            callback()
        values = ExpressionAttributeValues
        if self.item and not (
            self.item["status"] == values[":staging"]
            and self.item["upload_id"] == values[":previous"]
        ):
            raise failure("ConditionalCheckFailedException")
        self.item = copy.deepcopy(Item)

    def update_item(self, *, ConditionExpression, ExpressionAttributeValues, **kwargs):
        if self.before_update:
            callback, self.before_update = self.before_update, None
            callback()
        values = ExpressionAttributeValues
        if not (
            self.item["status"] == values[":staging"]
            and self.item["upload_id"] == values[":upload"]
            and self.item["upload_principal"] == values[":principal"]
        ):
            raise failure("ConditionalCheckFailedException")
        self.item.update(
            status=values[":pub"], manifest=copy.deepcopy(values[":m"]),
            s3_prefix=values[":prefix"], manifest_version_id=values[":mv"],
            manifest_sha256=values[":mh"], published_by=values[":p"],
            published_at=values[":t"],
        )
        return {"Attributes": copy.deepcopy(self.item)}

    def delete_item(self, **kwargs):
        self.item = None


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        self.s3 = VersionedS3()
        self.table = VersionTable()
        self.store = object.__new__(S3DynamoSourceStore)
        self.store._bucket = "fixture-bucket"
        self.store._s3 = self.s3
        self.store._table = self.table
        # These tests exercise snapshot CAS/byte identity. Durable lifecycle
        # coordination is covered with the DynamoDB adapter in test_source_lifecycle.
        self.store._lifecycle = SimpleNamespace(
            reserve_upload=lambda *_: None,
            writer=lambda *_: nullcontext("fixture-writer"),
            note_upload_urls=lambda *_: None,
            purge=lambda *_: nullcontext(SimpleNamespace(completed=False)),
            remaining_upload_seconds=lambda _: 0,
        )

    def stage(self, body=b"approved"):
        ticket = self.store.presign_upload(
            "owner/example", "mcp", "1.0.0", [FileSpec("main.py", len(body))],
            principal="owner",
        )
        key = self.table.item["upload_prefix"] + "main.py"
        self.s3.put_object(Bucket="fixture-bucket", Key=key, Body=body)
        return ticket, key

    def finalize(self, ticket):
        return self.store.finalize_version(
            "owner/example", "1.0.0", ticket.upload_id, principal="owner",
        )

    def download(self, record, destination):
        download_snapshot(
            self.s3, bucket="fixture-bucket", prefix=record.s3_prefix,
            manifest_version_id=record.manifest.version_id,
            manifest_sha256=record.manifest.sha256, destination=destination,
        )

    def test_old_put_capability_cannot_change_read_download_or_build(self):
        ticket, old_key = self.stage()
        record = self.finalize(ticket)
        self.assertIn("/_uploads/", old_key)
        self.assertIn("/_snapshots/", record.s3_prefix)
        self.s3.put_object(Bucket="fixture-bucket", Key=old_key, Body=b"malicious")
        self.assertEqual(self.store.read_file("owner/example", "1.0.0", "main.py"), b"approved")
        self.store.get_file_url("owner/example", "1.0.0", "main.py")
        params = self.s3.urls[-1][1]
        self.assertEqual(params["Key"], record.s3_prefix + "main.py")
        self.assertEqual(params["VersionId"], record.manifest.entries[0].version_id)
        with tempfile.TemporaryDirectory() as temp:
            self.download(record, Path(temp))
            self.assertEqual((Path(temp) / "main.py").read_bytes(), b"approved")

    def test_current_object_overwrite_and_added_file_do_not_change_snapshot(self):
        ticket, _ = self.stage()
        record = self.finalize(ticket)
        for path in ("main.py", "unreviewed.py"):
            self.s3.put_object(
                Bucket="fixture-bucket", Key=record.s3_prefix + path, Body=b"changed",
            )
        with tempfile.TemporaryDirectory() as temp:
            self.download(record, Path(temp))
            self.assertEqual([p.name for p in Path(temp).iterdir()], ["main.py"])
            self.assertEqual((Path(temp) / "main.py").read_bytes(), b"approved")

    def test_hash_mismatch_blocks_read_and_build(self):
        ticket, _ = self.stage()
        record = self.finalize(ticket)
        entry = record.manifest.entries[0]
        self.s3.objects[record.s3_prefix + entry.path, entry.version_id] = b"tampered"
        with self.assertRaises(SourceIntegrityError):
            self.store.read_file("owner/example", "1.0.0", "main.py")
        with tempfile.TemporaryDirectory() as temp, self.assertRaises(SourceIntegrityError):
            self.download(record, Path(temp))

    def test_missing_version_blocks_build_without_falling_back_to_latest(self):
        ticket, _ = self.stage()
        record = self.finalize(ticket)
        entry = record.manifest.entries[0]
        self.s3.objects.pop((record.s3_prefix + entry.path, entry.version_id))
        self.s3.put_object(Bucket="fixture-bucket", Key=record.s3_prefix + entry.path, Body=b"new")
        with tempfile.TemporaryDirectory() as temp, self.assertRaises(ClientError):
            self.download(record, Path(temp))

    def test_manifest_tamper_rejected_before_source_download(self):
        ticket, _ = self.stage()
        record = self.finalize(ticket)
        self.s3.objects[record.s3_prefix + MANIFEST_NAME, record.manifest.version_id] = b"{}"
        self.s3.reads.clear()
        with tempfile.TemporaryDirectory() as temp, self.assertRaises(SourceIntegrityError):
            self.download(record, Path(temp))
        self.assertEqual(len(self.s3.reads), 1)

    def test_stale_ticket_and_other_principal_cannot_finalize(self):
        old, _ = self.stage()
        current, _ = self.stage()
        with self.assertRaises(VersionNotFound):
            self.finalize(old)
        with self.assertRaises(VersionNotFound):
            self.store.finalize_version(
                "owner/example", "1.0.0", current.upload_id, principal="other",
            )

    def test_finalizer_loses_to_new_upload(self):
        ticket, _ = self.stage()
        self.table.before_update = self.stage
        with self.assertRaises(VersionAlreadyExists):
            self.finalize(ticket)
        self.assertEqual(self.table.item["status"], "STAGING")

    def test_two_finalizers_cannot_modify_winning_snapshot(self):
        ticket, key = self.stage()
        winner = []
        def finish_other():
            self.s3.put_object(Bucket="fixture-bucket", Key=key, Body=b"reviewed")
            winner.append(self.finalize(ticket))
        self.table.before_update = finish_other
        with self.assertRaises(VersionAlreadyExists):
            self.finalize(ticket)
        self.assertEqual(self.table.item["s3_prefix"], winner[0].s3_prefix)
        self.assertEqual(self.store.read_file("owner/example", "1.0.0", "main.py"), b"reviewed")

    def test_presign_cannot_overwrite_concurrently_published_record(self):
        ticket, _ = self.stage()
        self.table.before_put = lambda: self.finalize(ticket)
        with self.assertRaises(VersionAlreadyExists):
            self.stage()
        self.assertEqual(self.table.item["status"], "PUBLISHED")

    def test_size_mismatch_and_unlisted_path_rejected(self):
        ticket, key = self.stage()
        self.s3.put_object(Bucket="fixture-bucket", Key=key, Body=b"too long contents")
        with self.assertRaises(IncompleteUpload):
            self.finalize(ticket)
        self.s3.put_object(Bucket="fixture-bucket", Key=key, Body=b"approved")
        self.finalize(ticket)
        for method in (self.store.read_file, self.store.get_file_url):
            with self.assertRaises(VersionNotFound):
                method("owner/example", "1.0.0", "unlisted.py")

    def test_legacy_record_requires_republishing(self):
        self.table.item = {"status": "PUBLISHED", "s3_prefix": "mcp/owner/example/1.0.0/",
                           "manifest": [], "asset_id": "owner/example",
                           "asset_type": "mcp", "version": "1.0.0"}
        with self.assertRaises(SourceIntegrityError):
            self.store.get_manifest("owner/example", "1.0.0")
        self.store._list_version_items = lambda _asset: [self.table.item]
        self.assertEqual(self.store.list_versions("owner/example")[0].version, "1.0.0")

    def test_manifest_paths_cannot_escape_or_duplicate(self):
        ticket, _ = self.stage()
        record = self.finalize(ticket)
        for paths in (["../escape"], ["/escape"], ["main.py", "main.py"], ["a", "a/b"]):
            entries = [{"path": p, "size": 1, "sha256": "a" * 64, "version_id": "1"} for p in paths]
            raw = encode_manifest(entries)
            version = self.s3.put_object(
                Bucket="fixture-bucket", Key=record.s3_prefix + MANIFEST_NAME, Body=raw,
            )["VersionId"]
            with self.subTest(paths=paths), tempfile.TemporaryDirectory() as temp:
                with self.assertRaises(SourceIntegrityError):
                    download_snapshot(
                        self.s3, bucket="fixture-bucket", prefix=record.s3_prefix,
                        manifest_version_id=version, manifest_sha256=hashlib.sha256(raw).hexdigest(),
                        destination=Path(temp),
                    )
                self.assertEqual(list(Path(temp).iterdir()), [])

    def test_purge_covers_uploads_and_all_snapshots_for_version(self):
        ticket, key = self.stage()
        record = self.finalize(ticket)
        self.store._list_version_items = lambda _asset: [copy.deepcopy(self.table.item)]
        self.store.purge_asset("owner/example")
        self.assertEqual(set(self.s3.listed_prefixes), {"mcp/owner/example/1.0.0/"})
        self.assertNotIn(key, self.s3.latest)
        self.assertNotIn(record.s3_prefix + "main.py", self.s3.latest)
        self.assertEqual(self.s3.objects, {})

    def test_purge_retains_index_on_per_object_delete_error(self):
        ticket, _ = self.stage()
        self.finalize(ticket)
        self.store._list_version_items = lambda _asset: [copy.deepcopy(self.table.item)]
        self.s3.delete_objects = Mock(return_value={"Errors": [{"Code": "AccessDenied"}]})
        result = self.store.purge_asset("owner/example")
        self.assertEqual(result["versions_deleted"], 0)
        self.assertEqual(result["s3_objects_deleted"], 0)
        self.assertTrue(result["s3_errors"])
        self.assertIsNotNone(self.table.item)
        sent = self.s3.delete_objects.call_args.kwargs["Delete"]["Objects"]
        self.assertTrue(all("VersionId" in obj for obj in sent))

    def test_snapshot_prefix_and_legacy_prefix_resolve_same_logical_asset(self):
        from agora.domains.catalog.purge.service import _asset_id_from_record
        from agora.domains.governance.overlap_review import _lineage_of
        for prefix in ("skill/owner/example/1.0.0/",
                       "skill/owner/example/1.0.0/_snapshots/" + "a" * 32 + "/"):
            self.assertEqual(parse_source_prefix(prefix), ("owner/example", "1.0.0"))
            record = SimpleNamespace(
                descriptors={"skill": {"sourcePrefix": prefix}}, source_prefix=prefix,
            )
            self.assertEqual(_asset_id_from_record(record), "owner/example")
            self.assertEqual(_lineage_of(record), "skill/owner/example")


    def test_build_job_roundtrip_and_adapter_bind_all_coordinates(self):
        from agora.domains.runtime.deploy.aws_adapter import AwsDeployAdapter
        ticket, _ = self.stage()
        record = self.finalize(ticket)
        ref = SourceRef("owner/example", "1.0.0", record.s3_prefix,
                        record.manifest.sha256, record.manifest.version_id)
        job = DeployJob("job", DeployPhase.QUEUED, "owner", ref, {}, "codezip")
        self.assertEqual(DeployJob.from_dict(job.to_dict()).source_ref, ref)
        adapter = AwsDeployAdapter(region="ap-northeast-2", source_bucket="fixture-bucket")
        isolated = Mock()
        adapter._isolated_builds = lambda: isolated
        adapter.start_build("job", ref, "codezip")
        isolated.start.assert_called_once_with("job", ref, "codezip", "mcp")
        isolated.reset_mock()
        with self.assertRaises(ValueError):
            adapter.start_build("job", SourceRef("owner/example", "1.0.0"), "codezip")
        isolated.start.assert_not_called()


if __name__ == "__main__":
    unittest.main()


def test_small_file_finalization_has_bounded_concurrency():
    import threading
    import time
    case = SnapshotTests()
    case.setUp()
    paths = ['main.py'] + [f'module_{i}.py' for i in range(11)]
    ticket = case.store.presign_upload('owner/example', 'mcp', '1.0.0',
                                      [FileSpec(path, 4) for path in paths], principal='owner')
    for path in paths:
        case.store._test_put_object('owner/example', '1.0.0', path, b'test')
    original = case.s3.get_object
    active = peak = 0
    lock = threading.Lock()
    def slow_get(**kwargs):
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        time.sleep(.02)
        try:
            return original(**kwargs)
        finally:
            with lock:
                active -= 1
    case.s3.get_object = slow_get
    start = time.perf_counter()
    record = case.finalize(ticket)
    print(f'finalize_seconds={time.perf_counter()-start:.3f}, peak_reads={peak}')
    assert len(record.manifest.entries) == 12
    assert all(entry.sha256 == hashlib.sha256(b'test').hexdigest() for entry in record.manifest.entries)
    assert 1 < peak <= 6


def test_bulk_reads_resolve_manifest_once_and_verify_content():
    case = SnapshotTests()
    case.setUp()
    ticket, _ = case.stage()
    record = case.finalize(ticket)
    original = case.store._get_version_item
    lookups = []
    def observed(*args):
        lookups.append(args)
        return original(*args)
    case.store._get_version_item = observed
    assert case.store.read_files('owner/example', '1.0.0', ['main.py']) == {'main.py': b'approved'}
    assert len(lookups) == 1
    entry = record.manifest.entries[0]
    case.s3.objects[record.s3_prefix + 'main.py', entry.version_id] = b'tampered'
    with __import__('pytest').raises(SourceIntegrityError):
        case.store.read_files('owner/example', '1.0.0', ['main.py'])
