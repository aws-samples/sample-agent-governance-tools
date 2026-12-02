"""Bind Initializr origin to exact server-generated files and authenticated ownership."""
import hashlib
import json
import logging
import re

_log = logging.getLogger(__name__)


def source_digest(entries) -> str:
    rows = sorted((entry.path, int(entry.size), entry.sha256) for entry in entries)
    if not rows or len({row[0] for row in rows}) != len(rows):
        raise ValueError("Initializr source must have unique nonempty file paths")
    for path, size, sha in rows:
        if not path or path.startswith("/") or "\\" in path or ".." in path.split("/"):
            raise ValueError("Invalid generated source path")
        if size < 0 or not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{64}", sha):
            raise ValueError("Invalid generated source digest")
    return hashlib.sha256(json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def remember_generated_files(files: dict[str, bytes], principal: str, store) -> None:
    """Receipt failures preserve downloadable code but leave later approval manual."""
    from types import SimpleNamespace

    try:
        if not principal:
            raise ValueError("Missing authenticated generator")
        digest = source_digest(
            SimpleNamespace(path=path, size=len(content), sha256=hashlib.sha256(content).hexdigest())
            for path, content in files.items()
        )
        store.remember_initializr_source(principal, digest)
    except Exception as exc:
        _log.warning("Initializr origin receipt unavailable; generated code requires manual approval (%s)",
                     type(exc).__name__)
