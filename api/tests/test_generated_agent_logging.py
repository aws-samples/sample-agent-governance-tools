"""Execute generated callbacks and verify that response content stays out of logs."""
import importlib.util
import logging

import pytest

from agora.domains.playground.scaffold import MODEL_ID_MAP, ScaffoldSpec, build_scaffold


def generated_module(tmp_path, filename, memory=None):
    files = build_scaffold(ScaffoldSpec(
        name="logging-check", model=next(iter(MODEL_ID_MAP)),
        description="Synthetic logging test", system_prompt="Reply concisely.",
        memory=memory or {},
    ))
    path = tmp_path / filename
    path.write_bytes(files[f"agent/{filename}"])
    spec = importlib.util.spec_from_file_location(f"generated_{path.stem}", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_callback_never_logs_or_retains_model_content(tmp_path, capsys):
    callback = generated_module(tmp_path, "callback_handler.py").LineSafeCallbackHandler()
    event = {"reasoningText": "PRIVATE_REASONING\n", "data": "PRIVATE_RESPONSE\n"}
    for _ in range(50):
        callback(**event)
    callback(data="UNFINISHED_RESPONSE")
    callback(complete=True, result={"content": "PRIVATE_RESULT"})
    callback.flush()
    assert capsys.readouterr().out == ""
    assert "PRIVATE" not in repr(vars(callback))
    assert "UNFINISHED" not in repr(vars(callback))
    assert event["data"] == "PRIVATE_RESPONSE\n"


def test_callback_only_logs_declared_tool_metadata(tmp_path, capsys):
    cls = generated_module(tmp_path, "callback_handler.py").LineSafeCallbackHandler
    callback = cls(allowed_tool_names=(
        "directory___read_user", "PRIVATE_INPUT\nforged log entry",
    ))
    for name in ["directory___read_user", "PRIVATE_INPUT\nforged log entry"]:
        callback(event={"contentBlockStart": {"start": {"toolUse": {
            "name": name, "input": {"value": "PRIVATE_ARGUMENT"},
        }}}})
    assert capsys.readouterr().out.splitlines() == [
        "Tool #1: directory___read_user", "Tool #2: unregistered",
    ]
    assert callback.tool_count == 2
    quiet = cls(verbose_tool_use=False)
    quiet(event={"contentBlockStart": {"start": {"toolUse": {"name": "anything"}}}})
    assert quiet.tool_count == 1
    assert capsys.readouterr().out == ""


@pytest.mark.parametrize("memory", [{}, {"mode": "MANAGED", "strategies": ["SEMANTIC"]}])
def test_generated_logging_disables_sdk_conversation_payloads(tmp_path, memory):
    names = [
        "strands", "strands.event_loop", "strands.agent.conversation_manager",
        "bedrock_agentcore.memory.integrations.strands",
    ]
    previous = {name: logging.getLogger(name).level for name in names}
    try:
        for name in names:
            logging.getLogger(name).setLevel(logging.DEBUG)
        generated_module(tmp_path, "logging_config.py", memory).configure_logging()
        for name in names:
            assert not logging.getLogger(name).isEnabledFor(logging.INFO)
    finally:
        for name, level in previous.items():
            logging.getLogger(name).setLevel(level)


def test_generated_dependency_lock_is_installable_and_hashed(tmp_path):
    from packaging.requirements import Requirement
    from importlib.resources import files as package_files

    generated = build_scaffold(ScaffoldSpec(
        name="dependency-check", model=next(iter(MODEL_ID_MAP)),
        description="Synthetic dependency test", system_prompt="Reply concisely.",
    ))["requirements.txt"].decode()
    assert "--require-hashes" in generated
    requirements = {}
    for line in generated.replace("\\\n", " ").splitlines():
        if not line.strip() or line.startswith(("#", "--")):
            continue
        requirement, *hashes = line.split("--hash=")
        parsed = Requirement(requirement.strip())
        assert all(part.operator == "==" and "*" not in part.version for part in parsed.specifier)
        assert hashes and all(value.strip().startswith("sha256:") for value in hashes)
        requirements[parsed.name] = parsed
    assert {"strands-agents", "bedrock-agentcore", "mcp", "httpx", "starlette"} <= requirements.keys()
    # Development-only packages must not bloat the generated agent runtime.
    assert not {"pytest", "moto", "ruff"} & requirements.keys()
    source = package_files("agora.domains.playground").joinpath("runtime-requirements.in")
    for line in source.read_text().splitlines():
        if line and not line.startswith("#"):
            expected = Requirement(line)
            assert requirements[expected.name].specifier == expected.specifier


def test_generated_authentication_errors_log_types_not_provider_details(tmp_path, monkeypatch, caplog):
    from unittest.mock import Mock
    import httpx

    module = generated_module(tmp_path, "tools.py")
    monkeypatch.setattr(module, "_deployed_runtime", lambda: False)
    monkeypatch.setattr(module, "_dev_broker_token", Mock(
        side_effect=ValueError("PRIVATE_PROVIDER_DETAILS"),
    ))
    with caplog.at_level(logging.WARNING):
        assert module._get_token() is None
    assert "PRIVATE_PROVIDER_DETAILS" not in caplog.text
    assert "ValueError" in caplog.text

    caplog.clear()
    monkeypatch.setattr(module, "_get_token", lambda slot: None)
    monkeypatch.setattr(module, "require_forwarded_user_token", lambda slot: None)
    monkeypatch.setattr(module, "_dev_broker_call_handle", Mock(
        side_effect=ValueError("PRIVATE_HANDLE_DETAILS"),
    ))
    request = httpx.Request("POST", "https://gateway.example.invalid/mcp")
    with caplog.at_level(logging.WARNING):
        assert next(module._BearerAuth({}).auth_flow(request)) is request
    assert "Authorization" not in request.headers
    assert "X-Agora-Call" not in request.headers
    assert "PRIVATE_HANDLE_DETAILS" not in caplog.text
    assert "ValueError" in caplog.text


def test_generated_skill_parse_errors_do_not_log_skill_content(tmp_path, monkeypatch, caplog):
    from strands.vended_plugins.skills import Skill
    from unittest.mock import Mock

    module = generated_module(tmp_path, "tools.py")
    module._ROOT = tmp_path
    module._SKILL_DIRS = ["fixture"]
    folder = tmp_path / "skills" / "fixture"
    folder.mkdir(parents=True)
    (folder / "SKILL.md").write_text("# Fixture skill")
    monkeypatch.setattr(Skill, "from_content", Mock(side_effect=ValueError("PRIVATE_SKILL_TEXT")))
    with caplog.at_level(logging.WARNING):
        assert module.load_skills() == []
    assert "PRIVATE_SKILL_TEXT" not in caplog.text
    assert "ValueError" in caplog.text
