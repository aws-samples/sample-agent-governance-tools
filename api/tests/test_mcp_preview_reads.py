import threading
import time
from types import SimpleNamespace

from starlette.requests import Request

from agora.domains.runtime import router
from agora.shared import deps


def test_preview_filters_before_reading_and_bounds_parallel_reads(monkeypatch):
    calls = []
    active = 0
    peak = 0
    lock = threading.Lock()
    paths = [f"src/tool_{i}.py" for i in range(12)] + [
        "tests/test_tools.py",
        ".venv/dependency.py",
        "README.md",
    ]

    def read_file(asset, version, path):
        nonlocal active, peak
        with lock:
            calls.append(path)
            active += 1
            peak = max(peak, active)
        time.sleep(0.02)
        with lock:
            active -= 1
        return b'@mcp.tool()\ndef example():\n    """Example"""\n'

    store = SimpleNamespace(
        list_versions=lambda _: [
            SimpleNamespace(
                version="1", published_by="owner", manifest=SimpleNamespace(paths=lambda: paths)
            )
        ],
        read_file=read_file,
    )
    monkeypatch.setattr(deps, "get_source_store", lambda: store)
    monkeypatch.setattr(router, "_principal", lambda _: "owner")
    start = time.perf_counter()
    result = router.mcp_deploy_tools_preview(
        router.McpToolsPreviewRequest(asset_id="asset", version="1"), Request({"type": "http"})
    )
    print(
        f"preview_seconds={time.perf_counter() - start:.3f}, peak_reads={peak}, reads={len(calls)}"
    )
    assert len(result["tools"]) == 12
    assert len(calls) == 12
    assert 1 < peak <= 6


def test_preview_read_failure_does_not_return_partial_tools(monkeypatch):
    import pytest
    from fastapi import HTTPException
    from agora.shared.source_snapshot import SourceIntegrityError

    def read_file(*args):
        raise SourceIntegrityError("fixture integrity mismatch")

    store = SimpleNamespace(
        list_versions=lambda _: [
            SimpleNamespace(
                version="1",
                published_by="owner",
                manifest=SimpleNamespace(paths=lambda: ["server.py"]),
            )
        ],
        read_file=read_file,
    )
    monkeypatch.setattr(deps, "get_source_store", lambda: store)
    monkeypatch.setattr(router, "_principal", lambda _: "owner")
    with pytest.raises(HTTPException) as error:
        router.mcp_deploy_tools_preview(
            router.McpToolsPreviewRequest(asset_id="asset", version="1"), Request({"type": "http"})
        )
    assert error.value.status_code == 502
