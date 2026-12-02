"""Version-bound source manifest serialization and CodeBuild download.

This module uses only the standard library until the CLI creates an S3 client.
Source files are never imported or executed while being downloaded.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re

MANIFEST_NAME = ".agora-source-manifest.json"
_SHA256 = re.compile(r"[0-9a-f]{64}\Z")


class SourceIntegrityError(ValueError):
    """Source bytes or immutable coordinates do not match the reviewed manifest."""


MAX_SOURCE_FILES = 500
MAX_SOURCE_FILE_BYTES = 16 * 1024 * 1024
MAX_SOURCE_TOTAL_BYTES = 64 * 1024 * 1024
MAX_SOURCE_PATH_BYTES = 256


class SourceLimitExceeded(SourceIntegrityError):
    """Source metadata exceeds the shared upload/read/build resource budget."""


def validate_source_size(size: int) -> None:
    if not isinstance(size, int) or isinstance(size, bool) or size < 0:
        raise SourceIntegrityError("Source size must be a non-negative integer.")
    if size > MAX_SOURCE_FILE_BYTES:
        raise SourceLimitExceeded("A source file may not exceed 16 MiB.")


def validate_source_files(files) -> None:
    files = list(files)
    if not files or len(files) > MAX_SOURCE_FILES:
        raise SourceLimitExceeded("A source version must contain 1 to 500 files.")
    total = 0
    for path, size in files:
        safe_path(path)
        validate_source_size(size)
        total += size
    if total > MAX_SOURCE_TOTAL_BYTES:
        raise SourceLimitExceeded("A source version may not exceed 64 MiB.")


def parse_source_prefix(prefix: str) -> tuple[str, str]:
    parts = prefix.rstrip("/").split("/")
    if len(parts) not in (4, 6) or any(p in {"", ".", ".."} for p in parts):
        raise SourceIntegrityError("Invalid source prefix.")
    if len(parts) == 6 and (
        parts[4] != "_snapshots" or not re.fullmatch(r"[0-9a-f]{32}", parts[5])
    ):
        raise SourceIntegrityError("Invalid snapshot prefix.")
    return "/".join(parts[1:3]), parts[3]


def encode_manifest(entries: list[dict]) -> bytes:
    return json.dumps(
        {"schema_version": 1, "files": sorted(entries, key=lambda e: e["path"])},
        sort_keys=True, separators=(",", ":"), ensure_ascii=True,
    ).encode()


def safe_path(path: str) -> str:
    if not isinstance(path, str) or not path or path.startswith("/") or "\\" in path:
        raise SourceIntegrityError("Invalid source path.")
    if any(part in {"", ".", ".."} for part in path.split("/")):
        raise SourceIntegrityError("Invalid source path.")
    if any(ord(c) < 32 or ord(c) == 127 for c in path) or path == MANIFEST_NAME:
        raise SourceIntegrityError("Invalid or reserved source path.")
    if len(path.encode("utf-8")) > MAX_SOURCE_PATH_BYTES:
        raise SourceLimitExceeded("A source path may not exceed 256 UTF-8 bytes.")
    return path


def require_version(version_id: str | None) -> str:
    if not isinstance(version_id, str) or not version_id or version_id == "null":
        raise SourceIntegrityError("A versioned source snapshot is required.")
    return version_id


def read_verified(s3, *, bucket: str, key: str, entry: dict) -> bytes:
    version_id = require_version(entry.get("version_id"))
    size = entry["size"]
    validate_source_size(size)
    if not isinstance(entry.get("sha256"), str) or not _SHA256.fullmatch(entry["sha256"]):
        raise SourceIntegrityError("Invalid source digest.")
    response = s3.get_object(Bucket=bucket, Key=key, VersionId=version_id)
    body = response["Body"]
    try:
        data = body.read(size + 1)
    finally:
        body.close()
    if len(data) != size or hashlib.sha256(data).hexdigest() != entry["sha256"]:
        raise SourceIntegrityError("Source content differs from the published manifest.")
    return data


def download_snapshot(s3, *, bucket: str, prefix: str, manifest_version_id: str,
                      manifest_sha256: str, destination: Path) -> None:
    require_version(manifest_version_id)
    if not prefix.endswith("/") or "/_snapshots/" not in prefix:
        raise SourceIntegrityError("An immutable source snapshot prefix is required.")
    if not _SHA256.fullmatch(manifest_sha256):
        raise SourceIntegrityError("A source manifest digest is required.")
    if not destination.is_dir() or any(destination.iterdir()):
        raise SourceIntegrityError("Source destination must be an empty directory.")
    response = s3.get_object(
        Bucket=bucket, Key=prefix + MANIFEST_NAME, VersionId=manifest_version_id,
    )
    body = response["Body"]
    try:
        raw = body.read(1024 * 1024 + 1)
    finally:
        body.close()
    if len(raw) > 1024 * 1024 or hashlib.sha256(raw).hexdigest() != manifest_sha256:
        raise SourceIntegrityError("Source manifest digest mismatch.")
    manifest = json.loads(raw)
    if manifest.get("schema_version") != 1 or not isinstance(manifest.get("files"), list):
        raise SourceIntegrityError("Unsupported source manifest.")
    entries = manifest["files"]
    validate_source_files((entry["path"], entry["size"]) for entry in entries)
    paths = [safe_path(entry["path"]) for entry in entries]
    if not paths or len(paths) != len(set(paths)):
        raise SourceIntegrityError("Empty or duplicate source paths.")
    path_set = set(paths)
    for path in paths:
        if any(str(parent) in path_set for parent in Path(path).parents if str(parent) != "."):
            raise SourceIntegrityError("Conflicting source file and directory paths.")
    # Validate entries before writing; an error terminates the build before execution.
    for entry, path in zip(entries, paths, strict=True):
        data = read_verified(s3, bucket=bucket, key=prefix + path, entry=entry)
        target = destination / path
        target.parent.mkdir(parents=True, exist_ok=True)
        # Only this downloader writes into the fresh source directory.
        with target.open("xb") as stream:
            stream.write(data)


def main():
    import boto3
    download_snapshot(
        boto3.client("s3", region_name=(
            os.environ.get("SOURCE_REGION") or os.environ.get("AWS_DEFAULT_REGION")
        )),
        bucket=os.environ["SOURCE_BUCKET"],
        prefix=os.environ["SOURCE_S3_PREFIX"],
        manifest_version_id=os.environ["SOURCE_MANIFEST_VERSION_ID"],
        manifest_sha256=os.environ["SOURCE_MANIFEST_SHA256"],
        destination=Path(os.environ["CODEBUILD_SRC_DIR"]),
    )


if __name__ == "__main__":
    main()
