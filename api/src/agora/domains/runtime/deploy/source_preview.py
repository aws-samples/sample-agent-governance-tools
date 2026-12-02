"""Bounded reads of immutable source files; caller admits the publisher first."""
from concurrent.futures import ThreadPoolExecutor

from .tool_extract import is_mcp_source_path


def read_mcp_sources(store, asset_id: str, version: str, paths) -> dict[str, str]:
    selected = [path for path in paths if is_mcp_source_path(path)]
    if not selected:
        return {}
    bulk_read = getattr(store, "read_files", None)
    if callable(bulk_read):
        return {
            path: raw.decode("utf-8", errors="ignore") if isinstance(raw, bytes) else str(raw)
            for path, raw in bulk_read(asset_id, version, selected).items()
        }

    def read(path):
        # SourceStore verifies the pinned VersionId, length and SHA-256.
        raw = store.read_file(asset_id, version, path)
        return path, raw.decode("utf-8", errors="ignore") if isinstance(raw, bytes) else str(raw)

    with ThreadPoolExecutor(max_workers=min(6, len(selected))) as pool:
        return dict(pool.map(read, selected))
