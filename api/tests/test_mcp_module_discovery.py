import pytest

from agora.domains.runtime.deploy.tool_extract import discover_mcp_module


def test_discovery_ignores_embedded_source_and_nested_factory(tmp_path):
    (tmp_path / "a_template.py").write_text('SOURCE = """\nmcp = FastMCP("template")\n"""\n')
    (tmp_path / "b_factory.py").write_text(
        'def create():\n    mcp = FastMCP("local")\n    return mcp\n'
    )
    root = tmp_path / "src" / "actual_mcp"
    root.mkdir(parents=True)
    (root / "__init__.py").write_text("")
    (root / "server.py").write_text(
        'from mcp.server.fastmcp import FastMCP\nmcp = FastMCP("actual")\n'
    )
    assert discover_mcp_module(tmp_path) == ("actual_mcp.server", str(tmp_path / "src"))


def test_discovery_does_not_import_user_code_and_supports_annotation(tmp_path):
    (tmp_path / "server.py").write_text(
        'raise RuntimeError("must not execute")\nmcp: FastMCP = FastMCP("actual")\n'
    )
    assert discover_mcp_module(tmp_path)[0] == "server"


def test_templates_alone_are_not_a_server(tmp_path):
    (tmp_path / "template.py").write_text('SOURCE = """\nmcp = FastMCP("template")\n"""\n')
    with pytest.raises(RuntimeError, match="MCP"):
        discover_mcp_module(tmp_path)
