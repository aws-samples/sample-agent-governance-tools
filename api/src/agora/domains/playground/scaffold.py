"""Agent Initializr 스캐폴드 생성 — 순수함수(부수효과 없음).

build_scaffold(spec)의 출력 하나를 EXPLORE(트리)·GENERATE(zip)·DEPLOY(업로드)가
공유해요. publish/generators/code.py의 dict[str, bytes] 스타일을 계승해요.
"""
from __future__ import annotations

import io
import json
import re
import zipfile
from dataclasses import dataclass, field
from importlib.resources import files as package_files
from typing import Any

from ...shared.runtime_network import LOCAL_RUNTIME_HOST
from ...shared.bedrock_models import MODEL_ID_MAP as _MODEL_ID_MAP
from ...shared.bedrock_models import (
    PLATFORM_TEMPERATURE,
    model_metadata,
    model_supports_sampling_params,
)
from ...shared.gateway_denial import DENIAL_MESSAGES_BY_REASON
from ...shared.gateway_tools import (
    gateway_tool_name,
    gateway_tool_names,
    gateway_tool_prefixes,
)
from ...shared.memory import (
    MEMORY_NAMESPACE_TEMPLATES,
    MEMORY_RETRIEVAL_RELEVANCE_SCORE,
    MEMORY_RETRIEVAL_TOP_K,
    MEMORY_STRATEGY_NAMES,
    SUPPORTED_MEMORY_STRATEGIES,
)
from ...shared.actor import (
    AGENTCORE_ACTOR_ID_MAX_LENGTH,
    AGENTCORE_ACTOR_ID_PATTERN,
)
from ...shared.slug import gateway_target_name as _gateway_target_name
from ...shared.agent_blueprint import reject_disabled_builtin_tools

# 기존 import 경로를 유지해 playground 소비자가 shared 구현 위치를 알 필요 없게 해요.
MODEL_ID_MAP = _MODEL_ID_MAP

TIMEOUT_UNSUPPORTED_MESSAGE = (
    "AgentCore Runtime이 세션 상한을 관리하고, "
    "컨테이너 레벨 timeout은 아직 미지원입니다"
)
MAX_ITERATIONS_DESCRIPTION = (
    "Counts completed tool batches. max_iterations=1 stops after the first "
    "tool batch, before the model interprets its results."
)


@dataclass
class ToolRef:
    name: str
    kind: str  # "skill" | "mcp" | "agent"
    asset_id: str | None = None
    description: str = ""
    endpoint: str | None = None
    # Gateway가 라이브 tool 접두어(`{target}___{op}`)에 쓰는 정규화된 target name.
    # MCP authorization·selfcheck 비교 기준이에요(결함 #10). 없으면 name으로 폴백해요.
    target_name: str | None = None
    # Catalog binding이 Registry split 원장에서 확정한 operation별 Target 이름.
    operation_targets: dict[str, str] = field(default_factory=dict)
    # 새 Playground MCP 요청은 라우터가 비어 있지 않은 목록으로 검증해요.
    # 직접 호출·이미 생성된 legacy binding만 빈 목록으로 남을 수 있어요.
    operations: list[str] = field(default_factory=list)
    # Registry가 명시적으로 승인한 operation sensitivity만 담아요. 이름 추론값은
    # 실제 호출의 안전 근거가 될 수 없으므로 probe 허용 집합에 사용하지 않아요.
    operation_sensitivities: dict[str, str] = field(default_factory=dict)
    # 같은 승인 MCP에 실제 존재하지만 이 agent가 선택하지 않은 명시 READ operation.
    # Cedar/Gateway negative control 전용이며 일반 agent tool로 등록하지 않아요.
    authorization_probe_operations: list[str] = field(default_factory=list)
    # skill 본문(SKILL.md). 소스 모드 skill은 descriptors에 본문이 없고 S3에만 있어서
    # 라우터가 read_file로 읽어 채워요(build_scaffold는 순수함수 계약 유지).
    # 비어 있으면 그 skill은 배선에서 빠져요 — 배포를 막지는 않아요.
    skill_markdown: str | None = None


@dataclass
class ScaffoldSpec:
    name: str
    model: str            # 프론트 모델 id (MODEL_ID_MAP 키)
    description: str
    system_prompt: str
    tools: list[ToolRef] = field(default_factory=list)
    memory: dict[str, Any] = field(default_factory=dict)
    truncation: dict[str, Any] = field(default_factory=dict)
    max_tokens: int | None = None
    max_iterations: int | None = None
    timeout_seconds: int | None = None
    builtin_tools: list[str] = field(default_factory=list)
    language: str = "en"


# 도구 왕복 하나가 메시지 4개(user + assistant(toolUse) + user(toolResult) + assistant)를
# 쓰고, 복원 이력에서 tool 블록을 떼면 toolResult 만 담긴 메시지가 사라져요. 그래서 작은
# window 는 역할 교대가 깨진 이력을 모델에 보내 대화를 영구히 못 쓰게 만들어요(IH-70).
#
# ⚠️ 이 정리를 하는 주체는 SDK 가 아니라 생성 코드의 `_repair_restored_conversation` 이에요.
# 예전 주석은 SDK `_filter_restored_tool_context` 가 해준다고 적었지만 우리 구성에서는
# 거짓이에요 — 그 필드는 기본값 `False` 이고 `AgentCoreMemoryConfig(...)` 에서 켜지 않아요
# (IH-99, 2026-08-22 정정).
#
# router 의 하한과 같은 값이어야 해요 — 한쪽만 고치면 API 로 직접 들어온 값이 검증을
# 통과해 생성 코드에서 터져요.
SLIDING_WINDOW_MIN = 10


def normalize_truncation(value: dict[str, Any] | None) -> dict[str, Any]:
    """Normalize supported UI/Blueprint context-management spellings."""
    raw = dict(value or {})
    if not raw:
        return {}
    normalized_strategy = normalize_truncation_strategy(raw.get("strategy"))
    allowed_fields = {
        "sliding_window": {"strategy", "window_size", "num_messages"},
        "none": {"strategy"},
    }
    unexpected = sorted(set(raw) - allowed_fields[normalized_strategy])
    if unexpected:
        raise ValueError(
            "truncation fields are not valid for "
            f"{normalized_strategy}: {', '.join(unexpected)}"
        )

    if normalized_strategy == "sliding_window":
        if "window_size" in raw and "num_messages" in raw:
            raise ValueError(
                "truncation window_size and num_messages cannot both be set"
            )
        window_size = raw.get("window_size", raw.get("num_messages", 40))
        if isinstance(window_size, bool) or not isinstance(window_size, int):
            raise ValueError("truncation window_size must be an integer")
        if window_size < SLIDING_WINDOW_MIN:
            # IH-70: 도구 왕복 하나가 메시지 4개를 쓰고, Memory 복원이 toolResult 만 담긴
            # 메시지를 버려서 역할 교대가 깨져요. 작은 window 는 그 깨진 구간을 그대로
            # 모델에 보내 세션을 오염시켜요(실측 2026-08-22: window 5 에서 5번째 턴 실패).
            raise ValueError(
                "truncation window_size must be at least "
                f"{SLIDING_WINDOW_MIN}"
            )
        return {"strategy": normalized_strategy, "window_size": window_size}

    return {"strategy": "none"}


def normalize_memory(value: dict[str, Any] | None) -> dict[str, Any]:
    raw = dict(value or {"mode": "DISABLED"})
    mode = str(raw.get("mode", "DISABLED")).upper()
    if mode == "DISABLED":
        if set(raw) - {"mode"}:
            raise ValueError("DISABLED memory does not accept managed settings")
        return {"mode": "DISABLED"}
    if mode != "MANAGED":
        raise ValueError("memory mode must be DISABLED or MANAGED")

    unexpected = set(raw) - {
        "mode",
        "strategies",
        "strategy_configs",
        "retention_days",
    }
    if unexpected:
        raise ValueError(
            "unsupported memory fields: " + ", ".join(sorted(unexpected))
        )
    allowed = set(SUPPORTED_MEMORY_STRATEGIES)
    strategies = list(
        dict.fromkeys(str(item).upper() for item in raw.get("strategies", ()))
    )
    if not strategies:
        raise ValueError("MANAGED memory requires at least one strategy")
    invalid = sorted(set(strategies) - allowed)
    if invalid:
        raise ValueError(
            "unsupported memory strategies: " + ", ".join(invalid)
        )
    configs = raw.get("strategy_configs")
    normalized_configs = None
    if configs is not None:
        normalized_configs = _normalize_memory_strategy_configs(
            configs,
            strategies,
        )
    else:
        normalized_configs = _normalize_memory_strategy_configs(
            {
                strategy: {"name": MEMORY_STRATEGY_NAMES[strategy]}
                for strategy in strategies
            },
            strategies,
        )
    retention_days = raw.get("retention_days", 30)
    if (
        isinstance(retention_days, bool)
        or not isinstance(retention_days, int)
        or not 3 <= retention_days <= 365
    ):
        raise ValueError("memory retention_days must be between 3 and 365")
    normalized = {
        "mode": "MANAGED",
        "strategies": strategies,
        "retention_days": retention_days,
    }
    if normalized_configs is not None:
        normalized["strategy_configs"] = normalized_configs
    return normalized


_MEMORY_STRATEGY_NAME = re.compile(r"^[a-zA-Z][a-zA-Z0-9_]{0,47}$")
def _normalize_memory_strategy_configs(
    value: Any,
    strategies: list[str],
) -> dict[str, dict[str, Any]]:
    if not isinstance(value, dict) or set(value) != set(strategies):
        raise ValueError(
            "strategy_configs must match selected memory strategies"
        )
    normalized: dict[str, dict[str, Any]] = {}
    for strategy in strategies:
        config = value.get(strategy)
        if not isinstance(config, dict):
            raise ValueError(f"{strategy} strategy config must be an object")
        if set(config) != {"name"}:
            raise ValueError(f"{strategy} strategy config fields are invalid")
        name = config.get("name")
        if not isinstance(name, str) or not _MEMORY_STRATEGY_NAME.fullmatch(name):
            raise ValueError(f"{strategy} strategy name is invalid")
        output: dict[str, Any] = {
            "name": name,
            "namespaces": [MEMORY_NAMESPACE_TEMPLATES[strategy]],
        }
        normalized[strategy] = output
    return normalized


def _memory_retrieval_config(
    memory: dict[str, Any],
) -> dict[str, dict[str, int | float]]:
    """Project ledger-owned namespaces into the runtime SDK retrieval contract."""
    configs = memory.get("strategy_configs") or {}
    retrieval = {}
    for strategy in memory.get("strategies") or ():
        namespaces = (configs.get(strategy) or {}).get("namespaces") or ()
        if len(namespaces) != 1:
            raise ValueError(
                f"{strategy} requires exactly one server-owned namespace"
            )
        namespace = namespaces[0]
        if "{memoryStrategyId}" in namespace:
            raise ValueError(
                "server-owned memory namespace must not contain "
                "{memoryStrategyId}"
            )
        retrieval[namespace] = {
            "top_k": MEMORY_RETRIEVAL_TOP_K,
            "relevance_score": MEMORY_RETRIEVAL_RELEVANCE_SCORE,
        }
    return retrieval


def normalize_truncation_strategy(value: Any) -> str:
    """Return the canonical strategy for accepted UI and Blueprint spellings."""
    strategy = str(value if value is not None else "").strip().lower()
    strategy = strategy.replace("-", "_").replace(" ", "_")
    aliases = {
        "sliding": "sliding_window",
        "sliding_window": "sliding_window",
        "none": "none",
    }
    try:
        return aliases[strategy]
    except KeyError as exc:
        raise ValueError(
            f"unsupported truncation strategy: {value!r}"
        ) from exc


def _conversation_manager_projection(
    truncation: dict[str, Any],
) -> tuple[str, str]:
    strategy = truncation["strategy"]
    if strategy == "sliding_window":
        name = "SlidingWindowConversationManager"
        expression = f"{name}(window_size={truncation['window_size']})"
    else:
        name = "NullConversationManager"
        expression = f"{name}()"
    return name, expression


def _positive_limit(name: str, value: int | None) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ValueError(f"{name} must be a positive integer")
    return value


def _bedrock_model_id(model: str) -> str:
    return model_metadata(model)["bedrockModelId"]


def _skill_dir_name(tool: ToolRef) -> str:
    """생성물에서 이 skill을 담을 디렉터리명. frontmatter name과 맞춰요.

    Strands는 `from_file`로 읽을 때 디렉터리명과 frontmatter name이 다르면 경고를
    내요(실측 2026-07-28). 우리는 `from_content`로 읽어서 경고 대상은 아니지만,
    사람이 생성물을 열어볼 때 헷갈리지 않게 이름을 일치시켜요.
    """
    from ..catalog.registry.aws_mapping import _skill_name_slug
    md = tool.skill_markdown or ""
    for line in md.splitlines()[:12]:
        if line.strip().startswith("name:"):
            raw = line.split(":", 1)[1].strip().strip("\"'")
            if raw:
                return raw
    return _skill_name_slug(tool.name)


def build_scaffold(spec: ScaffoldSpec) -> dict[str, bytes]:
    if spec.language not in {"en", "ko"}:
        raise ValueError("Unsupported scaffold language")
    reject_disabled_builtin_tools(spec.builtin_tools)
    # IH-101 temporary disablement (2026-08-22): retain the generation path for
    # reactivation only after strands-agents-tools extras allow
    # bedrock-agentcore>=1.22.0.
    # builtin_tools = list(normalize_builtin_tools(spec.builtin_tools))
    model_id = _bedrock_model_id(spec.model)
    max_tokens = _positive_limit("max_tokens", spec.max_tokens)
    max_iterations = _positive_limit("max_iterations", spec.max_iterations)
    timeout_seconds = _positive_limit("timeout_seconds", spec.timeout_seconds)
    if timeout_seconds is not None:
        raise ValueError(TIMEOUT_UNSUPPORTED_MESSAGE)
    execution_limits = {
        key: value
        for key, value in (
            ("max_tokens", max_tokens),
            ("max_iterations", max_iterations),
        )
        if value is not None
    }
    if max_iterations is not None:
        execution_limits["max_iterations_description"] = (
            MAX_ITERATIONS_DESCRIPTION
        )
    truncation = normalize_truncation(spec.truncation)
    memory = normalize_memory(spec.memory)
    managed_memory = memory["mode"] == "MANAGED"
    memory_retrieval_config = _memory_retrieval_config(memory)
    conversation_manager = (
        _conversation_manager_projection(truncation)
        if truncation
        else None
    )
    # asset_id와 endpoint가 모두 결속된 MCP만 런타임 도구로 만들어요. 둘 중 하나라도
    # 없으면 authorization 대상과 실제 호출 대상의 동일성을 증명할 수 없으므로 제외해요.
    mcps = [
        t for t in spec.tools
        if t.kind == "mcp" and t.asset_id and t.endpoint
    ]

    def _target_name(m: ToolRef, operation: str = "") -> str:
        # Gateway가 라이브 tool 접두어에 쓰는 정규화된 이름을 authorization 비교 기준으로
        # 써요(결함 #10). 저장돼 있으면(신규·재등록 자산) 그 값을 쓰고, 없으면(기존 자산)
        # slug(name)를 Gateway와 같은 규칙으로 정규화해 폴백해요 — `.`·`_` 기존 자산도
        # backfill 없이 즉시 정합해요. ASCII-하이픈 자산은 정규화해도 name과 같아 무변.
        # (비-ASCII 기존 자산은 slug가 이미 hash8로 손실돼 이 폴백으론 복원 불가 — 저장된
        # target_name이 있어야 정합. shared.slug.gateway_target_name docstring 참고.)
        return (
            m.operation_targets.get(operation)
            or m.target_name
            or _gateway_target_name(m.name)
        )

    def _target_bindings(
        m: ToolRef,
    ) -> tuple[tuple[str, tuple[str, ...]], ...]:
        grouped: dict[str, list[str]] = {}
        for operation in m.operations:
            grouped.setdefault(
                _target_name(m, operation),
                [],
            ).append(operation)
        if not grouped:
            grouped[_target_name(m)] = []
        return tuple(
            (target_name, tuple(operations))
            for target_name, operations in grouped.items()
        )

    # 본문이 없는 skill은 배선에서 빠져요(라우터가 S3에서 못 읽은 경우).
    # 배포를 막지 않고 그 skill만 제외해요.
    skills = [t for t in spec.tools if t.kind == "skill" and (t.skill_markdown or "").strip()]
    skill_dirs = [_skill_dir_name(t) for t in skills]

    # 루트 main.py — AgentCore A2A codezip 진입점(entryPoint=["main.py"]).
    # sample/chatbot-agent 방식: Starlette 포트 9000, POST / (JSON-RPC), 카드, /ping.
    main_py = f'''"""{spec.name}: AgentCore A2A server entry point."""
from __future__ import annotations

import os
import uvicorn
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from agent.handler import handle_jsonrpc, load_agent_card
from agent.tools import set_call_handle, set_user_token

_AGENT_CARD_CACHE: dict | None = None


def _get_agent_card() -> dict:
    global _AGENT_CARD_CACHE
    if _AGENT_CARD_CACHE is None:
        _AGENT_CARD_CACHE = load_agent_card()
    return _AGENT_CARD_CACHE


async def _a2a(request: Request) -> Response:
    try:
        body = await request.json()
    except Exception:
        return JSONResponse(
            {{"jsonrpc": "2.0", "id": None, "error": {{"code": -32700, "message": "파싱 오류"}}}},
            status_code=400,
        )
    trace_headers = dict()
    for name in ("traceparent", "X-Amzn-Trace-Id"):
        value = request.headers.get(name)
        if value:
            trace_headers[name] = value
    session_id = request.headers.get(
        "X-Amzn-Bedrock-AgentCore-Runtime-Session-Id", ""
    )
    actor_id = request.headers.get("X-Agora-Actor-Id", "")

    # Clear missing credentials to prevent reuse across requests.

    _params = body.get("params") if isinstance(body, dict) else None
    _agora_context = (
        _params.get("agoraContext") if isinstance(_params, dict) else None
    )
    set_call_handle(
        _agora_context.get("callHandle")
        if isinstance(_agora_context, dict)
        else None
    )
    set_user_token(
        (request.headers.get("X-Agora-User-Token") or "").strip(),
        forwarded=(
            isinstance(_agora_context, dict)
            and _agora_context.get("userTokenForwarded") is True
        ),
    )
    return JSONResponse(handle_jsonrpc(
        body,
        trace_headers=trace_headers,
        session_id=session_id,
        actor_id=actor_id,
    ))


async def _agent_card(_request: Request) -> Response:
    return JSONResponse(_get_agent_card())


async def _ping(_request: Request) -> Response:
    return JSONResponse({{"status": "Healthy"}})


app = Starlette(
    routes=[
        Route("/", _a2a, methods=["POST"]),
        Route("/.well-known/agent-card.json", _agent_card, methods=["GET"]),
        Route("/ping", _ping, methods=["GET"]),
    ]
)

def serve() -> None:
    """Start the A2A listener only when explicitly invoked."""
    uvicorn.run(app, host=os.environ.get("AGORA_BIND_HOST", {LOCAL_RUNTIME_HOST!r}), port=9000)


if __name__ == "__main__":
    serve()
'''

    conversation_manager_import = (
        "from strands.agent.conversation_manager import "
        f"{conversation_manager[0]}\n"
        if conversation_manager
        else ""
    )
    conversation_manager_argument = (
        f"    conversation_manager={conversation_manager[1]},\n"
        if conversation_manager
        else ""
    )
    model_arguments = [f'model_id="{model_id}"']
    if max_tokens is not None:
        model_arguments.append(f"max_tokens={max_tokens}")
    if model_supports_sampling_params(spec.model):
        model_arguments.append(f"temperature={PLATFORM_TEMPERATURE}")
    model_arguments_source = ",\n    ".join(model_arguments)
    limit_hook_import = (
        "from agent.limits import IterationLimitHook\n"
        if max_iterations is not None
        else ""
    )
    limit_hook_argument = (
        f"    hooks=[IterationLimitHook(max_iterations={max_iterations})],\n"
        if max_iterations is not None
        else ""
    )
    memory_imports = (
        "import atexit\n"
        "from collections import OrderedDict\n"
        "\n"
        "from bedrock_agentcore.memory.integrations.strands.config import "
        "AgentCoreMemoryConfig\n"
        "from bedrock_agentcore.memory.integrations.strands.session_manager "
        "import AgentCoreMemorySessionManager\n"
        if managed_memory
        else ""
    )
    builtin_imports = ""
    builtin_helpers = ""
    # IH-101 temporary disablement. Re-enable this retained block only when
    # strands-agents-tools extras permit bedrock-agentcore>=1.22.0.
    # builtin_setup = ""
    # builtin_values: list[str] = []
    # if "browser" in builtin_tools:
    #     builtin_imports += (
    #         "from strands_tools.browser import AgentCoreBrowser\n"
    #     )
    #     builtin_setup += (
    #         "browser_tool = AgentCoreBrowser(\n"
    #         "    region=os.environ.get(\"AWS_REGION\") or "
    #         "os.environ.get(\"AWS_DEFAULT_REGION\"),\n"
    #         "    identifier=_required_builtin_id(\"AGORA_BROWSER_ID\"),\n"
    #         ")\n"
    #     )
    #     builtin_values.append("browser_tool.browser")
    #     builtin_requirements += (
    #         b"strands-agents-tools[agent-core-browser]>=0.8.6\n"
    #     )
    # if "code_interpreter" in builtin_tools:
    #     builtin_imports += (
    #         "from strands_tools.code_interpreter import "
    #         "AgentCoreCodeInterpreter\n"
    #     )
    #     builtin_setup += (
    #         "code_interpreter_tool = AgentCoreCodeInterpreter(\n"
    #         "    region=os.environ.get(\"AWS_REGION\") or "
    #         "os.environ.get(\"AWS_DEFAULT_REGION\"),\n"
    #         "    identifier=_required_builtin_id("
    #         "\"AGORA_CODE_INTERPRETER_ID\"),\n"
    #         ")\n"
    #     )
    #     builtin_values.append("code_interpreter_tool.code_interpreter")
    #     builtin_requirements += (
    #         b"strands-agents-tools[agent-core-code-interpreter]>=0.8.6\n"
    #     )
    # builtin_helpers = (
    #     "\n\ndef _required_builtin_id(name: str) -> str:\n"
    #     "    value = os.environ.get(name, \"\").strip()\n"
    #     "    if not value:\n"
    #     "        raise RuntimeError(f\"{name} is required for a CUSTOM "
    #     "AgentCore built-in tool\")\n"
    #     "    return value\n\n\n"
    #     f"{builtin_setup}"
    #     if builtin_tools
    #     else ""
    # )
    # builtin_tools_expression = ", ".join(builtin_values)
    # builtin_tools_list = (
    #     f", {builtin_tools_expression}" if builtin_tools_expression else ""
    # )
    memory_setup = (
        "    import logging\n"
        "\n"
        "    log = logging.getLogger(__name__)\n"
        '    memory_id = os.environ.get("AGORA_MEMORY_ID", "").strip()\n'
        "    memory_status = {\"status\": \"ok\", \"reason\": \"\"}\n"
        "    session_manager = None\n"
        "    actor_valid = bool(\n"
        "        actor_id\n"
        "        and len(actor_id) <= _AGENTCORE_ACTOR_ID_MAX_LENGTH\n"
        "        and _AGENTCORE_ACTOR_ID.fullmatch(actor_id)\n"
        "    )\n"
        "    deployed = os.environ.get(\"AGORA_RUNTIME_ENV\") == \"deployed\" or bool(\n"
        '        os.environ.get("AGORA_OAUTH_PROVIDER_NAME")\n'
        '        and os.environ.get("AGORA_WORKLOAD_IDENTITY_NAME")\n'
        "    )\n"
        "    if not memory_id or not session_id:\n"
        "        missing = \"AGORA_MEMORY_ID\" if not memory_id else \"session_id\"\n"
        "        if deployed:\n"
        "            raise RuntimeError(f\"MANAGED memory requires {missing}\")\n"
        "        memory_status = {\n"
        '            "status": "degraded",\n'
        '            "reason": (\n'
        '                "memory skipped: 로컬 실행에는 memory 를 쓰지 않아요"\n'
        '                f" (빠진 값: {missing}). 기억은 배포한 agent 에서만 동작해요 — "\n'
        '                "쓰기 MCP 도구와 같아요."\n'
        "            ),\n"
        "        }\n"
        '        log.warning("%s", memory_status["reason"])\n'
        "        agent = _create_agent(session_manager=None)\n"
        "        agent._agora_memory_status = memory_status\n"
        "        return agent\n"
        "    if not actor_valid:\n"
        "        memory_status = {\n"
        '            "status": "degraded",\n'
        '            "reason": "memory skipped: actor_id violates AgentCore contract",\n'
        "        }\n"
        '        log.error("%s", memory_status["reason"])\n'
        "    else:\n"
        "        memory_config = AgentCoreMemoryConfig(\n"
        "            memory_id=memory_id,\n"
        "            session_id=session_id,\n"
        "            actor_id=actor_id,\n"
        f"            retrieval_config={memory_retrieval_config!r},\n"
        "        )\n"
        "        # Keep the conversation available when optional memory restoration fails.\n"
        "        try:\n"
        "            session_manager = AgentCoreMemorySessionManager(\n"
        "                agentcore_memory_config=memory_config,\n"
        '                region_name=os.environ.get("AWS_REGION") or '
        'os.environ.get("AWS_DEFAULT_REGION"),\n'
        "            )\n"
        "        except Exception as error:\n"
        "            memory_status = {\n"
        '                "status": "degraded",\n'
        '                "reason": (\n'
        '                    f"memory restore failed: {type(error).__name__}: {error}"\n'
        "                ),\n"
        "            }\n"
        '            log.error("%s", memory_status["reason"])\n'
        "    agent = _create_agent(session_manager=session_manager)\n"
        "    agent._agora_memory_status = memory_status\n"
        "    return agent\n"
        if managed_memory
        else "    return _create_agent()\n"
    )
    cached_agent = (
        "_SESSION_AGENT_CACHE_MAX = 32\n"
        "_SESSION_AGENTS = OrderedDict()\n"
        "_SESSION_AGENT_ACTIVE = {}\n"
        "_SESSION_CONVERSATION_OBSERVATIONS = OrderedDict()\n"
        "_SESSION_AGENT_LOCK = RLock()\n"
        if managed_memory
        # **import 시점에 만들지 않아요** (2026-08-30). `Agent(tools=[MCPClient…])` 가
        # 그 자리에서 MCP `initialize` 를 하는데, 그때는 이번 호출의 delegation handle 이
        # 아직 없어요 — Gateway 가 `invalid_delegation` 으로 막고 agent 는 **도구 0개**로
        # 떠요. 첫 요청 안에서 만들면 handle 이 있어서 연결이 성립해요.
        else (
            "_CACHED_AGENT = None\n"
            "_CACHED_AGENT_LOCK = RLock()\n"
            "\n"
            "\n"
            "def _cached_agent():\n"
            '    """Initialize the agent after request credentials are available."""\n'
            "    global _CACHED_AGENT\n"
            "    with _CACHED_AGENT_LOCK:\n"
            "        if _CACHED_AGENT is None:\n"
            "            _CACHED_AGENT = _new_agent()\n"
            "        return _CACHED_AGENT\n"
        )
    )
    build_agent_body = (
        "    return _get_or_create_session_agent(session_id, actor_id)"
        if managed_memory
        else "    return _cached_agent()"
    )
    session_cache = (
        '''
def _cleanup_agent(agent: Agent) -> None:
    """Release MCP providers owned by an evicted Strands Agent."""
    agent.cleanup()


def _observe_conversation_messages(
    agent: Agent,
    *,
    key: tuple[str, str],
    source: str,
) -> None:
    """Record conversation continuity for the current session and actor."""
    import logging

    log = logging.getLogger(__name__)
    messages = getattr(agent, "messages", None)
    if not isinstance(messages, list):
        return
    current_count = len(messages)
    with _SESSION_AGENT_LOCK:
        previous = _SESSION_CONVERSATION_OBSERVATIONS.get(key)
        previous_count = (
            previous["message_count"] if previous is not None else None
        )
        if previous_count is None:
            integrity = {
                "status": "unknown",
                "reason": "conversation message baseline has not been observed",
                "previous_message_count": None,
                "current_message_count": current_count,
            }
        elif previous_count > 0 and current_count == 0:
            integrity = {
                "status": "degraded",
                "reason": (
                    "conversation context may be incomplete: messages dropped "
                    f"{previous_count} -> {current_count}"
                ),
                "previous_message_count": previous_count,
                "current_message_count": current_count,
            }
        elif current_count > 0:
            integrity = {
                "status": "ok",
                "reason": "",
                "previous_message_count": previous_count,
                "current_message_count": current_count,
            }
        else:
            integrity = dict(previous["integrity"])
        _SESSION_CONVERSATION_OBSERVATIONS[key] = {
            "message_count": current_count,
            "integrity": integrity,
        }
        _SESSION_CONVERSATION_OBSERVATIONS.move_to_end(key)
        while (
            len(_SESSION_CONVERSATION_OBSERVATIONS)
            > _SESSION_AGENT_CACHE_MAX * 2
        ):
            _SESSION_CONVERSATION_OBSERVATIONS.popitem(last=False)
        agent._agora_conversation_integrity = dict(integrity)
    log.info(
        "conversation messages observed: messages=%d previous=%s source=%s",
        current_count,
        previous_count if previous_count is not None else "none",
        source,
    )

    if not (
        previous_count is not None
        and previous_count > 0
        and current_count == 0
    ):
        return
    log.error(
        "conversation messages dropped: previous=%d current=%d source=%s",
        previous_count,
        current_count,
        source,
    )


def _trim_session_agents_locked() -> None:
    while len(_SESSION_AGENTS) > _SESSION_AGENT_CACHE_MAX:
        for key, agent in _SESSION_AGENTS.items():
            if _SESSION_AGENT_ACTIVE.get(id(agent), 0) == 0:
                del _SESSION_AGENTS[key]
                _cleanup_agent(agent)
                break
        else:
            # Defer eviction until active invocations release their leases.

            return


def _repair_restored_conversation(agent: Agent) -> None:
    """Restore role alternation without retaining incomplete tool or thinking blocks."""
    import logging

    log = logging.getLogger(__name__)
    messages = getattr(agent, "messages", None)
    message_count = len(messages) if isinstance(messages, list) else 0
    tool_block_messages = sum(
        1
        for message in messages or ()
        if isinstance(message, dict)
        and any(
            isinstance(block, dict)
            and ("toolUse" in block or "toolResult" in block)
            for block in message.get("content") or ()
        )
    )
    if not messages:
        log.info(
            "restored conversation inspected: messages=%d tool_blocks=%d changed=%s",
            message_count,
            tool_block_messages,
            "false",
        )
        return
    repaired: list = []

    dropped_orphaned = 0
    dropped_superseded = 0
    merges_skipped = 0
    for message in messages:
        role = message.get("role")
        original = list(message.get("content") or [])
        content = [
            block for block in original
            if "toolUse" not in block and "toolResult" not in block
        ]
        if len(content) != len(original):

            kept = [block for block in content if "reasoningContent" not in block]
            dropped_orphaned += len(content) - len(kept)
            content = kept
        if not content:

            continue
        previous = repaired[-1] if repaired else None
        if previous is not None and previous.get("role") == role:
            previous_content = list(previous.get("content") or [])
            previous_thinking = [
                block for block in previous_content
                if "reasoningContent" in block
            ]
            incoming_thinking = [
                block for block in content if "reasoningContent" in block
            ]
            if previous_thinking or incoming_thinking:

                merges_skipped += 1
                dropped_superseded += len(previous_thinking)
                repaired[-1] = {"role": role, "content": content}
                continue
            # Merge adjacent roles without combining signed thinking blocks.
            repaired[-1]["content"] = previous_content + content
            continue
        repaired.append({"role": role, "content": content})
    # Restored conversations must start with a user message.
    while repaired and repaired[0].get("role") != "user":
        repaired.pop(0)
    changed = repaired != messages
    log.info(
        "restored conversation inspected: messages=%d tool_blocks=%d changed=%s",
        message_count,
        tool_block_messages,
        str(changed).lower(),
    )
    if changed:
        log.info(
            "restored conversation repaired: %d -> %d messages",
            len(messages),
            len(repaired),
        )
        if dropped_orphaned or dropped_superseded or merges_skipped:

            log.info(
                "restored conversation thinking guard: dropped_orphaned=%d"
                " dropped_superseded=%d merges_skipped=%d",
                dropped_orphaned,
                dropped_superseded,
                merges_skipped,
            )
        messages[:] = repaired


def _get_or_create_session_agent(session_id: str, actor_id: str) -> Agent:
    key = (session_id, actor_id)
    with _SESSION_AGENT_LOCK:
        agent = _SESSION_AGENTS.get(key)
        if agent is None:
            agent = _new_agent(session_id=session_id, actor_id=actor_id)
            _repair_restored_conversation(agent)
            _observe_conversation_messages(agent, key=key, source="restore")
            _SESSION_AGENTS[key] = agent
            _trim_session_agents_locked()
        else:
            _SESSION_AGENTS.move_to_end(key)
        return agent


@contextmanager
def use_agent(*, session_id: str, actor_id: str):
    """Lease the agent for the current invocation."""
    require_forwarded_user_token()
    with _SESSION_AGENT_LOCK:
        agent = _get_or_create_session_agent(session_id, actor_id)
        agent_key = id(agent)
        _SESSION_AGENT_ACTIVE[agent_key] = _SESSION_AGENT_ACTIVE.get(agent_key, 0) + 1
    try:
        with agent._agora_invocation_lock:
            # Refresh the agent-owned credentials before each invocation.

            slot = getattr(agent, "_agora_call_handle_slot", None)
            if slot is not None:
                slot.update({
                    "value": current_call_handle(),
                    "user_token": current_user_token(),
                    "user_token_forwarded": user_token_was_forwarded(),
                })
            yield agent
    finally:
        with _SESSION_AGENT_LOCK:
            remaining = _SESSION_AGENT_ACTIVE[agent_key] - 1
            if remaining:
                _SESSION_AGENT_ACTIVE[agent_key] = remaining
            else:
                del _SESSION_AGENT_ACTIVE[agent_key]
            _trim_session_agents_locked()


def _cleanup_session_agents() -> None:
    with _SESSION_AGENT_LOCK:
        agents = list(_SESSION_AGENTS.values())
        _SESSION_AGENTS.clear()
    for agent in agents:
        _cleanup_agent(agent)


atexit.register(_cleanup_session_agents)
'''
        if managed_memory
        else '''
def _observe_conversation_messages(
    agent: Agent,
    *,
    key: tuple[str, str],
    source: str,
) -> None:
    """No restored conversation is available when memory is disabled."""
    return None


@contextmanager
def use_agent(*, session_id: str, actor_id: str):
    """Lease the agent for the current invocation."""
    require_forwarded_user_token()
    # Set request credentials before initializing MCP clients.

    agent = _cached_agent()
    with agent._agora_invocation_lock:
        # Refresh the agent-owned credentials before each invocation.

        slot = getattr(agent, "_agora_call_handle_slot", None)
        if slot is not None:
            slot.update({
                "value": current_call_handle(),
                "user_token": current_user_token(),
                "user_token_forwarded": user_token_was_forwarded(),
            })
        yield agent
'''
    )
    core_py = f'''"""{spec.name}: model, prompt, and tool configuration."""
import os
import pathlib
import re
from contextlib import contextmanager
from threading import RLock

{memory_imports}\
from strands import Agent
{conversation_manager_import}\
from strands.models import BedrockModel
{builtin_imports}\

{limit_hook_import}\
from agent.callback_handler import LineSafeCallbackHandler
from agent.tools import (
    current_call_handle,
    current_user_token,
    load_mcp_clients,
    load_skills,
    new_call_handle_slot,
    require_forwarded_user_token,
    user_token_was_forwarded,
)

_AGENTCORE_ACTOR_ID = re.compile({AGENTCORE_ACTOR_ID_PATTERN!r})
_AGENTCORE_ACTOR_ID_MAX_LENGTH = {AGENTCORE_ACTOR_ID_MAX_LENGTH}

model = BedrockModel(
    {model_arguments_source},
)

_PROMPT_PATH = pathlib.Path(__file__).resolve().parent.parent / "system_prompt.md"
SYSTEM_PROMPT = _PROMPT_PATH.read_text(encoding="utf-8")
{builtin_helpers}\

# Register skills as plugins and MCP clients as tools.

def _create_agent(*, session_manager=None) -> Agent:
    callback_handler = LineSafeCallbackHandler(allowed_tool_names={tuple(
        name for mcp in mcps for operation in mcp.operations
        for name in gateway_tool_names(_target_name(mcp, operation), operation)
    )!r})
    # Populate credentials before MCP initialization.
    handle_slot = new_call_handle_slot()
    handle_slot.update({{
        "value": current_call_handle(),
        "user_token": current_user_token(),
        "user_token_forwarded": user_token_was_forwarded(),
    }})
    agent = Agent(
        model=model,
        system_prompt=SYSTEM_PROMPT,
{conversation_manager_argument}\
        tools=[*load_mcp_clients(handle_slot)],
        plugins=[*load_skills()],
{limit_hook_argument}\
        session_manager=session_manager,
        callback_handler=callback_handler,
    )
    agent._agora_callback_handler = callback_handler
    agent._agora_invocation_lock = RLock()
    agent._agora_call_handle_slot = handle_slot
    return agent


def _new_agent(*, session_id: str = "", actor_id: str = "") -> Agent:
{memory_setup}\


{cached_agent}\

{session_cache}\

def build_agent(*, session_id: str, actor_id: str) -> Agent:
{build_agent_body}


class AgentRunResult(str):
    """Text-compatible result carrying aggregate-only invocation usage."""

    def __new__(cls, text: str, *, usage: dict):
        value = super().__new__(cls, text)
        value.usage = usage
        return value


def _metric_snapshot(metrics) -> dict:
    usage = getattr(metrics, "accumulated_usage", {{}}) or {{}}
    accumulated = getattr(metrics, "accumulated_metrics", {{}}) or {{}}
    tools = {{}}
    for name, metric in (getattr(metrics, "tool_metrics", {{}}) or {{}}).items():
        tools[name] = {{
            "call_count": getattr(metric, "call_count", 0),
            "success_count": getattr(metric, "success_count", 0),
            "error_count": getattr(metric, "error_count", 0),
            "total_time": getattr(metric, "total_time", 0),
        }}
    return {{
        "input_tokens": usage.get("inputTokens", 0),
        "output_tokens": usage.get("outputTokens", 0),
        "total_tokens": usage.get("totalTokens", 0),
        "cache_read_input_tokens": usage.get("cacheReadInputTokens", 0),
        "cache_write_input_tokens": usage.get("cacheWriteInputTokens", 0),
        "latency_ms": accumulated.get("latencyMs", 0),
        "cycle_count": getattr(metrics, "cycle_count", 0),
        "cycle_durations": list(getattr(metrics, "cycle_durations", ()) or ()),
        "tool_metrics": tools,
    }}


def _metric_delta(current, previous):
    return current - previous if current >= previous else current


def _invocation_usage(metrics, before: dict) -> dict:
    after = _metric_snapshot(metrics)
    usage = {{
        field: _metric_delta(after[field], before[field])
        for field in (
            "input_tokens",
            "output_tokens",
            "total_tokens",
            "cache_read_input_tokens",
            "cache_write_input_tokens",
            "latency_ms",
            "cycle_count",
        )
    }}
    usage["cycle_durations"] = after["cycle_durations"][
        len(before["cycle_durations"]):
    ]
    tools = {{}}
    for name, metric in after["tool_metrics"].items():
        previous = before["tool_metrics"].get(name, {{}})
        delta = {{
            field: _metric_delta(metric[field], previous.get(field, 0))
            for field in (
                "call_count",
                "success_count",
                "error_count",
                "total_time",
            )
        }}
        if delta["call_count"] or delta["success_count"] or delta["error_count"]:
            tools[name] = delta
    usage["tool_metrics"] = tools
    return usage


def run_agent(text: str, *, session_id: str, actor_id: str) -> str:
    """Run the agent and return its text response with invocation usage."""
    with use_agent(session_id=session_id, actor_id=actor_id) as agent:
        key = (session_id, actor_id)
        _observe_conversation_messages(agent, key=key, source="turn_start")
        before = _metric_snapshot(getattr(agent, "event_loop_metrics", None))
        try:
            result = agent(text)
            metrics = getattr(result, "metrics", None)
            return AgentRunResult(
                str(result),
                usage=(
                    _invocation_usage(metrics, before)
                    if metrics is not None
                    else {{}}
                ),
            )
        except Exception as error:
            metrics = getattr(agent, "event_loop_metrics", None)
            if metrics is not None:
                error._agora_usage = _invocation_usage(metrics, before)

            messages = getattr(agent, "messages", None)
            if messages and messages[-1].get("role") == "user":
                messages.append({{"role": "assistant", "content": [
                    {{"text": "(이 턴은 오류로 응답하지 못했어요.)"}}
                ]}})
            raise
        finally:
            _observe_conversation_messages(agent, key=key, source="turn_end")
            callback_handler = getattr(agent, "_agora_callback_handler", None)
            flush = getattr(callback_handler, "flush", None)
            if callable(flush):
                flush()
'''

    # Use literal templates to preserve the generated f-strings.
    # _MCP_ASSETS의 "name"은 생성 코드에서 authorization 비교 기준(target_name)으로
    # 쓰여요 — Gateway 정규화 이름을 넣어야 라이브 tool 접두어와 매칭돼요(결함 #10).
    mcp_assets = repr([
        {
            "asset_id": m.asset_id,
            "name": target_name,
            "endpoint": m.endpoint,
            "tool_prefixes": gateway_tool_prefixes(target_name),
            "operations": list(target_operations),
            "allowed_tool_names": tuple(
                tool_name
                for operation in target_operations
                for tool_name in gateway_tool_names(
                    target_name,
                    operation,
                )
            ),
        }
        for m in mcps
        for target_name, target_operations in _target_bindings(m)
    ])
    skill_dirs_lit = ", ".join(repr(d) for d in skill_dirs)
    error_helpers_py = r'''
_ERROR_TEXT_LIMIT = 256
_ERROR_DETAIL_LIMIT = 12
_ERROR_DATA_DEPTH_LIMIT = 4
_ERROR_DATA_NODE_LIMIT = 64
_ERROR_DATA_FIELD_LIMIT = 24
_SENSITIVE_FIELD_PARTS = (
    "authorization",
    "credential",
    "password",
    "secret",
    "token",
    "api_key",
    "apikey",
)
_BEARER_RE = re.compile(r"(?i)\bBearer\s+\S+")
_EMAIL_RE = re.compile(
    r"(?i)\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b"
)
_SECRET_ASSIGNMENT_RE = re.compile(
    r"(?i)(?:[\"'])?(?:access[_-]?token|refresh[_-]?token|id[_-]?token|"
    r"client[_-]?secret|api[_-]?key|password|credential|authorization)"
    r"(?:[\"'])?\s*[:=]\s*"
    r"(?:\"[^\"]*\"|'[^']*'|[^\s,;}\]]+)"
)
_SAFE_ENUM_RE = re.compile(r"^[A-Z][A-Z0-9_]{0,63}$")
_SAFE_COORDINATE_RE = re.compile(r"^[A-Za-z0-9_.:/=;-]{1,200}$")


def _byte_size(value) -> int:
    if isinstance(value, bytes):
        return len(value)
    return len(str(value).encode("utf-8", errors="replace"))


def _new_disclosure_stats() -> dict:
    return {
        "redacted_fields": 0,
        "redacted_bytes": 0,
        "omitted_fields": 0,
        "omitted_bytes": 0,
        "_nodes": 0,
    }


def _is_sensitive_field(name) -> bool:
    normalized = str(name).strip().lower().replace("-", "_")
    return any(part in normalized for part in _SENSITIVE_FIELD_PARTS)


def _redact_text(value, stats: dict, limit: int = _ERROR_TEXT_LIMIT) -> str:
    text = (
        value.decode("utf-8", errors="replace")
        if isinstance(value, bytes)
        else str(value)
    )

    def _replace(pattern, marker: str, current: str) -> str:
        def _sub(match):
            stats["redacted_fields"] += 1
            stats["redacted_bytes"] += _byte_size(match.group(0))
            return marker

        return pattern.sub(_sub, current)

    text = _replace(_BEARER_RE, "<redacted:bearer>", text)
    text = _replace(_EMAIL_RE, "<redacted:email>", text)
    text = _replace(
        _SECRET_ASSIGNMENT_RE,
        "<redacted:secret-assignment>",
        text,
    )
    encoded = text.encode("utf-8", errors="replace")
    if len(encoded) > limit:
        kept = encoded[:limit].decode("utf-8", errors="ignore")
        stats["omitted_fields"] += 1
        stats["omitted_bytes"] += len(encoded) - len(
            kept.encode("utf-8", errors="replace")
        )
        return kept + "...[truncated]"
    return text


def _sanitize_data(value, stats: dict, *, depth: int = 0):
    if (
        depth > _ERROR_DATA_DEPTH_LIMIT
        or stats["_nodes"] >= _ERROR_DATA_NODE_LIMIT
    ):
        stats["omitted_fields"] += 1
        if isinstance(value, (str, bytes, int, float, bool)) or value is None:
            stats["omitted_bytes"] += _byte_size(value)
        return "<omitted:structure-limit>"
    stats["_nodes"] += 1
    if isinstance(value, dict):
        output = {}
        for index, (key, item) in enumerate(value.items()):
            if index >= _ERROR_DATA_FIELD_LIMIT:
                stats["omitted_fields"] += len(value) - index
                break
            safe_key = _redact_text(key, stats, limit=80)
            if _is_sensitive_field(key):
                stats["redacted_fields"] += 1
                stats["redacted_bytes"] += _byte_size(item)
                output[safe_key] = "<redacted:sensitive-field>"
            else:
                output[safe_key] = _sanitize_data(
                    item,
                    stats,
                    depth=depth + 1,
                )
        return output
    if isinstance(value, (list, tuple)):
        output = [
            _sanitize_data(item, stats, depth=depth + 1)
            for item in value[:_ERROR_DATA_FIELD_LIMIT]
        ]
        if len(value) > _ERROR_DATA_FIELD_LIMIT:
            stats["omitted_fields"] += len(value) - _ERROR_DATA_FIELD_LIMIT
        return output
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str) and _SAFE_ENUM_RE.fullmatch(value):
        return value
    stats["omitted_fields"] += 1
    stats["omitted_bytes"] += _byte_size(value)
    return "<omitted:string>"


def _public_stats(stats: dict) -> dict:
    return {key: value for key, value in stats.items() if not key.startswith("_")}


def _response_coordinates(response) -> dict:
    coordinates = {}
    status = getattr(response, "status_code", None)
    if isinstance(status, int):
        coordinates["http_status"] = status
    headers = getattr(response, "headers", None)
    if headers is not None:
        for name, key in (
            ("x-amzn-requestid", "request_id"),
            ("x-amz-request-id", "request_id"),
            ("x-amzn-trace-id", "trace_id"),
        ):
            observed = headers.get(name)
            if observed and _SAFE_COORDINATE_RE.fullmatch(str(observed)):
                coordinates[key] = str(observed)
    return coordinates


def _field(value, name: str):
    if isinstance(value, dict):
        return value.get(name)
    return getattr(value, name, None)


def _coordinate(value):
    if isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str) and _SAFE_COORDINATE_RE.fullmatch(value):
        return value
    return None


def _value_length(value) -> int | None:
    if isinstance(value, (str, bytes, list, tuple, dict)):
        return len(value)
    return None


def _result_coordinates(result, *, tool: str | None = None) -> dict:
    coordinates = {"error_type": type(result).__name__}
    if tool:
        coordinates["tool"] = tool
    for name in ("code", "http_status", "status_code", "request_id", "trace_id"):
        observed = _coordinate(_field(result, name))
        if observed is not None:
            key = "http_status" if name == "status_code" else name
            coordinates[key] = observed
    content_length = _value_length(_field(result, "content"))
    if content_length is not None:
        coordinates["content_length"] = content_length
    structured = _field(result, "structuredContent")
    if structured is None:
        structured = _field(result, "structured_content")
    structured_length = _value_length(structured)
    if structured_length is not None:
        coordinates["structured_content_length"] = structured_length
    return coordinates


def _structured_mcp_error(error) -> dict | None:
    mcp_error = getattr(error, "error", None)
    if mcp_error is None:
        return None
    stats = _new_disclosure_stats()
    structured = {
        "code": _sanitize_data(getattr(mcp_error, "code", None), stats),
        "message": _redact_text(getattr(mcp_error, "message", ""), stats),
        "data": _sanitize_data(getattr(mcp_error, "data", None), stats),
    }
    structured["redaction"] = _public_stats(stats)
    return structured


def _exception_details(error: BaseException) -> list[dict]:
    """Flatten exception groups/chains with bounded, body-free diagnostics."""
    details: list[dict] = []
    seen: set[int] = set()
    stack: list[tuple[str, BaseException]] = [("root", error)]
    while stack and len(details) < _ERROR_DETAIL_LIMIT:
        relation, current = stack.pop()
        if id(current) in seen:
            continue
        seen.add(id(current))
        stats = _new_disclosure_stats()
        detail = {
            "relation": relation,
            "type": type(current).__name__,
            "message": _redact_text(current, stats),
        }
        response = getattr(current, "response", None)
        if response is not None:
            detail.update(_response_coordinates(response))
        mcp_error = _structured_mcp_error(current)
        if mcp_error is not None:
            detail["mcp_error"] = mcp_error
        disclosure = _public_stats(stats)
        if any(disclosure.values()):
            detail["redaction"] = disclosure
        details.append(detail)
        remaining = _ERROR_DETAIL_LIMIT - len(details)
        if isinstance(current, BaseExceptionGroup):
            stack.extend(
                ("group", child)
                for child in reversed(current.exceptions[:remaining])
            )
        context = current.__context__
        if context is not None and context is not current.__cause__:
            stack.append(("context", context))
        if current.__cause__ is not None:
            stack.append(("cause", current.__cause__))
    return details


def _exception_reason(error: BaseException) -> str:
    parts = []
    for detail in _exception_details(error):
        suffix = []
        if "http_status" in detail:
            suffix.append(f"status={detail['http_status']}")
        if "request_id" in detail:
            suffix.append(f"request_id={detail['request_id']}")
        if "trace_id" in detail:
            suffix.append(f"trace_id={detail['trace_id']}")
        if "mcp_error" in detail:
            suffix.append(
                "mcp_error="
                + json.dumps(
                    detail["mcp_error"],
                    ensure_ascii=False,
                    default=str,
                )
            )
        metadata = f" [{', '.join(suffix)}]" if suffix else ""
        parts.append(
            f"{detail['type']}: {detail['message']}{metadata}"
        )
    return " | ".join(parts)


def _protocol_error_payload(result) -> dict:
    return {
        "isError": True,
        **_result_coordinates(result),
    }


_AGORA_DENIAL_MESSAGES = @@DENIAL_MESSAGES@@
_AGORA_DENIAL_REASON_BY_MESSAGE = {
    message: reason for reason, message in _AGORA_DENIAL_MESSAGES.items()
}


def _denial_reason(result) -> str:
    """Match failed tool results against known Gateway denial messages."""
    content = _field(result, "content")
    if not isinstance(content, (list, tuple)):
        return ""
    for item in content[:_ERROR_DATA_FIELD_LIMIT]:
        text = _field(item, "text")
        if isinstance(text, str):
            reason = _AGORA_DENIAL_REASON_BY_MESSAGE.get(text.strip(), "")
            if reason:
                return reason
    return ""


def _tool_probe_payload(result, *, tool: str) -> dict:
    status = _field(result, "status")
    is_error = bool(_field(result, "isError")) or status == "error"
    payload = {
        "status": "error" if is_error else "success",
        **_result_coordinates(result, tool=tool),
    }

    if is_error and (reason := _denial_reason(result)):
        payload["denial_reason"] = reason
    return payload
'''.replace(
        "@@DENIAL_MESSAGES@@",
        repr(dict(DENIAL_MESSAGES_BY_REASON)),
    )
    logging_config_py = '''"""Generated agent logging contract: operational metadata only."""
from __future__ import annotations

import logging
import sys

log = logging.getLogger("agent")


def configure_logging() -> None:
    """Keep SDK conversation and model payloads out of default logs."""
    logging.getLogger("bedrock_agentcore.app").propagate = False
    logging.basicConfig(
        stream=sys.stdout,
        format="%(levelname)s %(name)s %(message)s",
    )
    log.setLevel(logging.INFO)
    for name in (
        "strands",
        "strands.event_loop",
        "strands.agent.conversation_manager",
        "bedrock_agentcore.memory.integrations.strands",
    ):
        logging.getLogger(name).setLevel(logging.WARNING)
'''
    callback_handler_py = '''"""Emit declared tool metadata without model text or reasoning."""
from __future__ import annotations

import re


class LineSafeCallbackHandler:
    """Count tool events without retaining response or argument content."""

    def __init__(
        self, verbose_tool_use: bool = True, *, allowed_tool_names: tuple[str, ...] = (),
    ) -> None:
        self.tool_count = 0
        self._verbose_tool_use = verbose_tool_use
        self._allowed_tool_names = frozenset(
            name for name in allowed_tool_names
            if isinstance(name, str) and re.fullmatch(r"[A-Za-z0-9_.:-]{1,200}", name)
        )

    def flush(self) -> None:
        """Compatibility hook; response text is never buffered."""

    def __call__(self, **kwargs: object) -> None:
        event = kwargs.get("event")
        if not isinstance(event, dict):
            return
        block = event.get("contentBlockStart")
        start = block.get("start") if isinstance(block, dict) else None
        tool_use = start.get("toolUse") if isinstance(start, dict) else None
        if not isinstance(tool_use, dict):
            return
        self.tool_count += 1
        if self._verbose_tool_use:
            name = tool_use.get("name")
            safe_name = (
                name if isinstance(name, str) and name in self._allowed_tool_names
                else "unregistered"
            )
            print(f"Tool #{self.tool_count}: {safe_name}")
'''
    tools_py = '''"""Load selected skills and MCP clients with environment-specific credentials."""
import asyncio
import base64
import binascii
import concurrent.futures
import contextvars
import json
import logging
import math
import os
import pathlib
import re
import time

import boto3
import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client
from strands.tools.mcp import MCPClient

log = logging.getLogger(__name__)


_ROOT = pathlib.Path(__file__).resolve().parent.parent


_SKILL_DIRS: list[str] = [@@SKILL_DIRS@@]


_baked_mcp_assets: list[dict] = @@MCP_ASSETS@@


_injected_mcp_assets = os.environ.get("AGORA_MCP_ASSETS", "").strip()
_MCP_ASSETS: list[dict] = (
    json.loads(_injected_mcp_assets) if _injected_mcp_assets else _baked_mcp_assets
)

_token_cache: dict = {"value": None, "exp": 0.0}
@@ERROR_HELPERS@@


def _deployed_runtime() -> bool:
    """Detect a deployed runtime to disable local credential fallbacks."""
    if os.environ.get("AGORA_RUNTIME_ENV") == "deployed":
        return True
    return bool(
        os.environ.get("AGORA_OAUTH_PROVIDER_NAME")
        and os.environ.get("AGORA_WORKLOAD_IDENTITY_NAME")
    )


def _identity_token() -> str | None:
    """Obtain a Gateway access token through AgentCore Identity."""
    provider = os.environ.get("AGORA_OAUTH_PROVIDER_NAME")
    workload_name = os.environ.get("AGORA_WORKLOAD_IDENTITY_NAME")
    if not provider or not workload_name:
        return None
    client = boto3.client("bedrock-agentcore")
    workload_token = client.get_workload_access_token(
        workloadName=workload_name,
    )["workloadAccessToken"]
    scope = os.environ.get("AGORA_OAUTH_SCOPE", "")
    resp = client.get_resource_oauth2_token(
        workloadIdentityToken=workload_token,
        resourceCredentialProviderName=provider,
        scopes=[scope] if scope else [],
        oauth2Flow="M2M",
    )
    return resp.get("accessToken")


def _env_token() -> str | None:
    """Obtain a Gateway access token from local client credentials."""
    url = os.environ.get("COGNITO_TOKEN_URL")
    cid = os.environ.get("COGNITO_CLIENT_ID")
    secret = os.environ.get("COGNITO_CLIENT_SECRET")
    if not (url and cid and secret):
        return None
    scope = os.environ.get("COGNITO_SCOPE", "")
    form = {"grant_type": "client_credentials"}
    if scope:
        form["scope"] = scope
    resp = httpx.post(url, data=form, auth=(cid, secret), timeout=10)
    resp.raise_for_status()
    data = resp.json()
    _token_cache["exp"] = time.time() + float(data.get("expires_in", 3600))
    return data.get("access_token")


def _dev_broker_token() -> str | None:
    """Exchange a local development credential for a Gateway access token."""
    url = os.environ.get("AGORA_DEV_TOKEN_URL")
    credential = os.environ.get("AGORA_DEV_CREDENTIAL")
    if not (url and credential):
        return None
    resp = httpx.post(
        url,
        headers={"Authorization": f"Bearer {credential}"},
        timeout=10,
    )
    if resp.status_code == 401:
        raise RuntimeError(
            "dev 크리덴셜이 만료되었거나 폐기됐어요. "
            "포털에서 dev 크리덴셜을 재발급하세요."
        )
    resp.raise_for_status()
    data = resp.json()
    _token_cache["exp"] = time.time() + float(data["expires_in"])
    return data.get("access_token")


def _dev_broker_call_handle() -> str:
    """Request a fresh local call handle for each invocation."""
    if _deployed_runtime():

        return ""
    url = os.environ.get("AGORA_DEV_CALL_HANDLE_URL")
    credential = os.environ.get("AGORA_DEV_CREDENTIAL")
    if not (url and credential):
        return ""
    resp = httpx.post(
        url,
        headers={"Authorization": f"Bearer {credential}"},
        timeout=10,
    )
    if resp.status_code == 401:
        raise RuntimeError(
            "dev 크리덴셜이 만료되었거나 폐기됐어요. "
            "포털에서 dev 크리덴셜을 재발급하세요."
        )
    resp.raise_for_status()
    return str(resp.json().get("delegation_handle") or "")


def _get_token(slot: dict | None = None) -> str | None:
    """Use the forwarded user token or the environment-appropriate token provider."""
    if slot is not None:
        user_token = slot.get("user_token")
        user_token_forwarded = slot.get("user_token_forwarded") is True
        if isinstance(user_token, str) and user_token:
            return user_token
        if user_token_forwarded:
            return None
    if _token_cache["value"] and time.time() < _token_cache["exp"] - 60:
        return _token_cache["value"]

    _token_cache["exp"] = 0.0
    try:
        if _deployed_runtime():

            token = _identity_token()
            if token is None:
                log.warning(
                    "AgentCore Identity 토큰이 비었어요. 배포 런타임에서는 dev 폴백을 "
                    "쓰지 않아요 — MCP 도구 없이 계속해요."
                )
        else:
            token = _dev_broker_token() or _env_token()
    except Exception as e:
        log.warning("MCP 토큰 발급 실패: %s", type(e).__name__)
        return None
    if token:
        _token_cache["value"] = token
        if not _token_cache["exp"]:
            # Refresh before the default one-hour token lifetime expires.
            _token_cache["exp"] = time.time() + 3300
    return token


_CALL_HANDLE: contextvars.ContextVar = contextvars.ContextVar(
    "agora_call_handle", default=""
)
_USER_TOKEN: contextvars.ContextVar = contextvars.ContextVar(
    "agora_user_token", default=""
)
_USER_TOKEN_FORWARDED: contextvars.ContextVar = contextvars.ContextVar(
    "agora_user_token_forwarded", default=False
)


def set_call_handle(handle) -> None:
    """Store the current request's delegation handle."""
    _CALL_HANDLE.set(handle if isinstance(handle, str) else "")


def current_call_handle() -> str:
    """Return the current request's delegation handle, or an empty string."""
    return _CALL_HANDLE.get()


def set_user_token(token, *, forwarded: bool = False) -> None:
    """Store the current user token and its forwarding declaration."""
    _USER_TOKEN.set(token if isinstance(token, str) else "")
    _USER_TOKEN_FORWARDED.set(forwarded is True)


def current_user_token() -> str:
    """Return the current user access token, or an empty string."""
    return _USER_TOKEN.get()


def user_token_was_forwarded() -> bool:
    """Return whether the portal declared a forwarded user token."""
    return _USER_TOKEN_FORWARDED.get()


_FORWARDED_USER_TOKEN_MESSAGES = {
    "user_token_not_forwarded": (
        "포털이 사람 토큰 전달을 선언했지만 Runtime 헤더에서 찾지 못했어요."
    ),
    "user_token_expired": "전달된 사람 토큰이 만료됐어요.",
    "user_token_invalid": "전달된 사람 토큰의 만료 시각을 확인할 수 없어요.",
}


class ForwardedUserTokenError(RuntimeError):
    """Preserve user-token forwarding failures at the A2A boundary."""

    def __init__(self, reason: str):
        message = _FORWARDED_USER_TOKEN_MESSAGES.get(reason)
        if message is None:
            raise ValueError("지원하지 않는 사람 토큰 오류 사유예요.")
        super().__init__(message)
        self.reason = reason

        self._agora_user_token_reason = reason


def _user_token_expiry(token: str) -> float | None:
    """Read token expiry; Gateway remains responsible for signature verification."""
    try:
        parts = token.split(".")
        if len(parts) != 3:
            return None
        encoded = parts[1]
        encoded += "=" * (-len(encoded) % 4)
        claims = json.loads(
            base64.urlsafe_b64decode(encoded.encode("ascii")).decode("utf-8")
        )
    except (
        binascii.Error,
        UnicodeDecodeError,
        UnicodeEncodeError,
        ValueError,
        TypeError,
    ):
        return None
    if not isinstance(claims, dict):
        return None
    expiry = claims.get("exp")
    if isinstance(expiry, bool) or not isinstance(expiry, (int, float)):
        return None
    expiry = float(expiry)
    return expiry if math.isfinite(expiry) else None


def require_forwarded_user_token(
    slot: dict | None = None,
    *,
    now: float | None = None,
) -> None:
    """Require the declared user token to be present and unexpired."""
    if slot is None:
        token = current_user_token()
        forwarded = user_token_was_forwarded()
    else:
        token = slot.get("user_token")
        forwarded = slot.get("user_token_forwarded") is True
    if not forwarded:
        return
    if not isinstance(token, str) or not token:
        raise ForwardedUserTokenError("user_token_not_forwarded")
    expiry = _user_token_expiry(token)
    if expiry is None:
        raise ForwardedUserTokenError("user_token_invalid")
    if expiry <= (time.time() if now is None else now):
        raise ForwardedUserTokenError("user_token_expired")


def new_call_handle_slot() -> dict:
    """Create an agent-owned slot for request credentials."""
    return {
        "value": "",
        "user_token": "",
        "user_token_forwarded": False,
    }


class _BearerAuth(httpx.Auth):
    """Attach current credentials from the agent-owned slot across MCP transport threads."""

    def __init__(self, handle_slot: dict):
        self._handle_slot = handle_slot

    def auth_flow(self, request):
        require_forwarded_user_token(self._handle_slot)
        token = _get_token(self._handle_slot)
        if token:
            request.headers["Authorization"] = f"Bearer {token}"

        handle = str(self._handle_slot.get("value") or "")
        if not handle:

            try:
                handle = _dev_broker_call_handle()
            except Exception as e:  # noqa: BLE001
                log.warning("dev 호출 handle 발급 실패: %s", type(e).__name__)
                handle = ""
        if handle:
            request.headers["X-Agora-Call"] = handle
        yield request


async def _probe_gateway_authorization(
    *, tool: str, endpoint: str, arguments: dict
) -> dict:
    """Probe Gateway authorization and return structured observations."""
    phase = "initialize"
    try:
        async with streamablehttp_client(
            endpoint,
            auth=_BearerAuth({
                "value": current_call_handle(),
                "user_token": current_user_token(),
                "user_token_forwarded": user_token_was_forwarded(),
            }),
        ) as (read_stream, write_stream, _):
            async with ClientSession(read_stream, write_stream) as session:
                await session.initialize()
                phase = "tools_call"
                result = await session.call_tool(tool, arguments)
    except Exception as error:
        exceptions = _exception_details(error)
        status = next(
            (
                detail["http_status"]
                for detail in exceptions
                if "http_status" in detail
            ),
            None,
        )
        request_id = next(
            (
                detail["request_id"]
                for detail in exceptions
                if "request_id" in detail
            ),
            None,
        )
        identifier = None
        for detail in exceptions:
            mcp_error = detail.get("mcp_error")
            if not isinstance(mcp_error, dict):
                continue
            error_data = mcp_error.get("data")
            identifier = {
                "code": mcp_error.get("code"),
                "reason": (
                    error_data.get("reasonCode")
                    if isinstance(error_data, dict)
                    else None
                ),
            }
            break
        candidate = {
            "kind": "exception",
            "phase": phase,
            "http_status": status,
            "request_id": request_id,
            "gateway_identifier": identifier,
            "exceptions": exceptions,
        }
        return {
            "outcome": "UNKNOWN",
            "source": "gateway_probe_candidate",
            "reason": (
                "Gateway deny candidate is untrusted until Agora observes "
                "a Gateway-owned identifier independently."
            ),
            "candidate": candidate,
        }
    if getattr(result, "isError", False):
        protocol_error = _protocol_error_payload(result)
        return {
            "outcome": "UNKNOWN",
            "source": "gateway_probe_candidate",
            "reason": (
                "MCP isError is a tool result, not Gateway authorization evidence."
            ),
            "candidate": {
                "kind": "tool_result",
                "phase": "tools_call",
                "tool": tool,
                "gateway_identifier": None,
                "protocol_error": protocol_error,
            },
        }
    return {
        "outcome": "ALLOW",
        "source": "gateway_authorization",
        "status": 200,
    }


def probe_gateway_authorization(
    *, tool: str, endpoint: str, arguments: dict
) -> dict:
    """Run the async MCP client outside Starlette's active event loop."""
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as executor:
        return executor.submit(
            asyncio.run,
            _probe_gateway_authorization(
                tool=tool,
                endpoint=endpoint,
                arguments=arguments,
            ),
        ).result()


def _bound_operation(tool_name: str, target_prefixes: tuple[str, ...]) -> str | None:
    """Resolve a Gateway tool name to an operation on the selected asset."""
    for prefix in target_prefixes:
        if tool_name.startswith(prefix) and len(tool_name) > len(prefix):
            return tool_name[len(prefix):]
    return None


def _belongs_to_target(tool, *, target_prefixes: tuple[str, ...], **_kwargs) -> bool:
    return _bound_operation(
        str(getattr(tool, "tool_name", "")),
        target_prefixes,
    ) is not None


def _belongs_to_binding(
    tool,
    *,
    allowed_tool_names: tuple[str, ...],
    target_prefixes: tuple[str, ...],
    **_kwargs,
) -> bool:
    tool_name = str(getattr(tool, "tool_name", ""))
    if allowed_tool_names:
        return tool_name in allowed_tool_names

    return _bound_operation(tool_name, target_prefixes) is not None


def _binding_tool_prefixes(binding: dict) -> tuple[str, ...]:
    """Read current bindings and derive prefixes for legacy three-field bindings."""
    prefixes = binding.get("tool_prefixes")
    if prefixes:
        return tuple(prefixes)
    target_name = binding["name"]
    targets = dict.fromkeys((target_name, target_name.replace("-", "_")))
    return tuple(f"{target}___" for target in targets)


def _binding_allowed_tool_names(binding: dict) -> tuple[str, ...]:
    names = binding.get("allowed_tool_names")
    if names:
        return tuple(names)
    operations = binding.get("operations") or ()
    target_name = binding["name"]
    targets = dict.fromkeys((target_name, target_name.replace("-", "_")))
    return tuple(
        f"{target}___{operation}"
        for operation in operations
        for target in targets
    )


def load_skills() -> list:
    """Load selected skill content as AgentSkills plugins."""
    if not _SKILL_DIRS:
        return []
    from strands.vended_plugins.skills import AgentSkills, Skill

    loaded = []
    for rel in _SKILL_DIRS:
        try:
            md = (_ROOT / "skills" / rel / "SKILL.md").read_text(encoding="utf-8")
            loaded.append(Skill.from_content(md))
        except Exception as e:
            log.warning(
                "skill 로드 실패: %s — 이 skill만 제외하고 기동해요.",
                type(e).__name__,
            )
    return [AgentSkills(skills=loaded)] if loaded else []


def load_mcp_clients(handle_slot: dict | None = None) -> list:
    """Create MCP clients that read current credentials before each request."""
    if not _MCP_ASSETS:
        return []
    clients = []
    for binding in _MCP_ASSETS:
        url = binding["endpoint"]
        target_prefixes = _binding_tool_prefixes(binding)
        allowed_tool_names = _binding_allowed_tool_names(binding)
        slot = handle_slot if handle_slot is not None else new_call_handle_slot()

        def _factory(url=url, slot=slot):
            return streamablehttp_client(url, auth=_BearerAuth(slot))
        clients.append(MCPClient(
            _factory,
            tool_filters={
                "allowed": [
                    lambda tool, allowed_tool_names=allowed_tool_names,
                    target_prefixes=target_prefixes, **kwargs:
                    _belongs_to_binding(
                        tool,
                        allowed_tool_names=allowed_tool_names,
                        target_prefixes=target_prefixes,
                        **kwargs,
                    )
                ]
            },
            continue_on_error=True,
        ))
    return clients
'''.replace(
        "@@ERROR_HELPERS@@", error_helpers_py
    ).replace("@@MCP_ASSETS@@", mcp_assets).replace("@@SKILL_DIRS@@", skill_dirs_lit)

    handler_py = '''"""Handle A2A JSON-RPC requests and report runtime observations."""
from __future__ import annotations

from importlib.metadata import PackageNotFoundError, version as distribution_version
import json
import logging
import math
import pathlib
import re
from contextlib import contextmanager

_AGENT_CARD_PATH = pathlib.Path(__file__).resolve().parent.parent / "agent-card.json"


_EXPECTED_MCP: list[tuple[str, tuple[str, ...], bool]] = [@@EXPECTED_MCP@@]
_EXPECTED_SKILLS: list[str] = [@@EXPECTED_SKILLS@@]
_EXPECTED_TOOLS: list[str] = [
    name for name, _patterns, _exact in _EXPECTED_MCP
] + _EXPECTED_SKILLS
_EXECUTION_LIMITS = @@EXECUTION_LIMITS@@
_USER_TOKEN_ERROR_CODE = -32004
_USER_TOKEN_ERROR_MESSAGE = (
    "사용자 인증 토큰을 전달하거나 갱신한 뒤 다시 시도해 주세요."
)
_USER_TOKEN_ERROR_REASONS = frozenset({
    "user_token_not_forwarded",
    "user_token_expired",
    "user_token_invalid",
})
_PROBEABLE_READ_TOOLS: frozenset[str] = frozenset([@@PROBEABLE_READ_TOOLS@@])
_AUTHORIZATION_PROBE_TOOLS: frozenset[str] = frozenset(
    [@@AUTHORIZATION_PROBE_TOOLS@@]
)
_GATEWAY_ENDPOINTS: frozenset[str] = frozenset([@@GATEWAY_ENDPOINTS@@])
_DECLARED_MEMORY_MODE = @@DECLARED_MEMORY_MODE@@
@@ERROR_HELPERS@@

log = logging.getLogger(__name__)

_USAGE_COUNT_FIELDS = (
    "input_tokens",
    "output_tokens",
    "total_tokens",
    "cache_read_input_tokens",
    "cache_write_input_tokens",
    "cycle_count",
)
_USAGE_DURATION_FIELDS = ("latency_ms",)
_TOOL_METRIC_COUNT_FIELDS = ("call_count", "success_count", "error_count")
_TOOL_METRIC_DURATION_FIELDS = ("total_time",)
_TOOL_METRICS_MAX = 50
_TOOL_NAME_MAX_LENGTH = 200
_TOOL_NAME_CHARS = re.compile(r"^[A-Za-z0-9_.:-]+$")
_TOOL_METRICS_UNKNOWN_REASON = "invalid_or_excess_tool_names"


def _non_negative_number(value, *, integer: bool):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if not math.isfinite(value) or value < 0:
        return None
    if integer and not isinstance(value, int):
        return None
    return value


def _safe_tool_metric_name(name) -> bool:
    if (
        not isinstance(name, str)
        or len(name) > _TOOL_NAME_MAX_LENGTH
        or name.count("___") != 1
    ):
        return False
    target, operation = name.split("___", 1)
    return bool(
        target
        and operation
        and _TOOL_NAME_CHARS.fullmatch(target)
        and _TOOL_NAME_CHARS.fullmatch(operation)
    )


def _usage_metadata(raw) -> dict | None:
    """Copy only aggregate counters; prompts, arguments, results and memory stay out."""
    if not isinstance(raw, dict):
        return None
    usage = {}
    for field in _USAGE_COUNT_FIELDS:
        value = _non_negative_number(raw.get(field), integer=True)
        if value is not None:
            usage[field] = value
    for field in _USAGE_DURATION_FIELDS:
        value = _non_negative_number(raw.get(field), integer=False)
        if value is not None:
            usage[field] = value
    durations = raw.get("cycle_durations")
    if isinstance(durations, (list, tuple)):
        safe_durations = [
            value
            for item in durations
            if (value := _non_negative_number(item, integer=False)) is not None
        ]
        usage["cycle_durations"] = safe_durations
    raw_tools = raw.get("tool_metrics")
    if isinstance(raw_tools, dict):
        tools = {}
        discarded = 0
        for name, raw_metric in raw_tools.items():
            if (
                not _safe_tool_metric_name(name)
                or not isinstance(raw_metric, dict)
                or len(tools) >= _TOOL_METRICS_MAX
            ):
                discarded += 1
                continue
            metric = {}
            for field in _TOOL_METRIC_COUNT_FIELDS:
                value = _non_negative_number(raw_metric.get(field), integer=True)
                if value is not None:
                    metric[field] = value
            for field in _TOOL_METRIC_DURATION_FIELDS:
                value = _non_negative_number(raw_metric.get(field), integer=False)
                if value is not None:
                    metric[field] = value
            tools[name] = metric
        usage["tool_metrics"] = tools
        if discarded:
            usage.update({
                "tool_metrics_status": "unknown",
                "tool_metrics_reason": _TOOL_METRICS_UNKNOWN_REASON,
                "tool_metrics_discarded_count": discarded,
            })
    return usage or None


def _bedrock_agentcore_version() -> str | None:
    """Observe the distribution installed in this Runtime image."""
    try:
        return distribution_version("bedrock-agentcore")
    except PackageNotFoundError:
        return None


def load_agent_card() -> dict:
    return json.loads(_AGENT_CARD_PATH.read_text(encoding="utf-8"))


def _match_expected(registered: list) -> list:
    """Return missing MCP tools and skills using their respective naming rules."""
    names = list(registered)
    missing = []
    for want, patterns, exact in _EXPECTED_MCP:
        matched = (
            any(r in patterns for r in names)
            if exact
            else any(any(r.startswith(prefix) for prefix in patterns) for r in names)
        )
        if not matched:
            missing.append(want)
    if _EXPECTED_SKILLS and "skills" not in names:
        missing.extend(_EXPECTED_SKILLS)
    return missing


def _observe_conversation_manager(agent) -> dict | None:
    """Return the conversation manager configuration applied by Strands."""
    manager = getattr(agent, "conversation_manager", None)
    if manager is None:
        return None
    name = type(manager).__name__
    parameter_names = {
        "SlidingWindowConversationManager": ("window_size",),
        "SummarizingConversationManager": (
            "summary_ratio",
            "preserve_recent_messages",
        ),
        "NullConversationManager": (),
    }.get(name, ())
    return {
        "name": name,
        "parameters": {
            parameter: getattr(manager, parameter)
            for parameter in parameter_names
            if hasattr(manager, parameter)
        },
    }


def _observe_model(agent) -> dict:
    """Read the model selected by the live Strands Agent."""
    config = getattr(getattr(agent, "model", None), "config", None)
    model_id = config.get("model_id") if isinstance(config, dict) else None
    if not isinstance(model_id, str) or not model_id:
        return {"status": "unknown", "model_id": None}
    return {"status": "ok", "model_id": model_id}


def _observe_memory(agent) -> dict:
    """Read runtime Memory attachment and retrieval namespaces."""
    # The session manager is available only through this SDK attribute.

    manager = getattr(agent, "_session_manager", None)
    config = getattr(manager, "config", None)
    runtime_status = getattr(agent, "_agora_memory_status", None)
    retrieval_config = getattr(config, "retrieval_config", None)
    status = (
        runtime_status.get("status")
        if isinstance(runtime_status, dict)
        else "ok"
    )
    reason = (
        str(runtime_status.get("reason") or "")
        if isinstance(runtime_status, dict)
        else ""
    )
    retrieval_namespaces = (
        sorted(
            namespace
            for namespace in retrieval_config
            if isinstance(namespace, str) and namespace.strip()
        )
        if isinstance(retrieval_config, dict)
        else []
    )
    retrieval_configuration_observed = (
        isinstance(retrieval_config, dict)
        and bool(retrieval_namespaces)
        and len(retrieval_namespaces) == len(retrieval_config)
    )
    if _DECLARED_MEMORY_MODE == "MANAGED" and manager is None:
        status = "degraded"
        reason = reason or (
            "MANAGED Memory session manager를 runtime에서 관측할 수 없어요."
        )
        configuration_status = "unknown"
        mode = None
        retrieval_namespaces = []
    elif _DECLARED_MEMORY_MODE == "MANAGED":
        configuration_status = (
            "ok" if retrieval_configuration_observed else "unknown"
        )
        mode = "MANAGED"
    elif manager is not None:
        status = "degraded"
        reason = reason or (
            "DISABLED Memory 선언과 달리 session manager가 부착돼 있어요."
        )
        configuration_status = (
            "ok" if retrieval_configuration_observed else "unknown"
        )
        mode = "MANAGED"
    else:
        configuration_status = "ok"
        mode = "DISABLED"
        retrieval_namespaces = []
    return {
        "status": status,
        "reason": reason,
        "configuration_status": configuration_status,
        "mode": mode,
        "runtime_retrieval_namespaces": retrieval_namespaces,
        "session_manager_attached": manager is not None,
        "session_manager_type": type(manager).__name__ if manager else None,
        "memory_id_present": bool(getattr(config, "memory_id", "")),
    }


def _observe_conversation_integrity(agent) -> dict:
    """Read session-scoped conversation continuity observations."""
    observed = getattr(agent, "_agora_conversation_integrity", None)
    if isinstance(observed, dict):
        return dict(observed)
    return {
        "status": "unknown",
        "reason": "conversation message baseline has not been observed",
        "previous_message_count": None,
        "current_message_count": None,
    }


@contextmanager
def _request_agent(*, session_id: str, actor_id: str):
    try:
        from agent.core import use_agent
    except ImportError:
        try:
            from agent.core import build_agent
        except ImportError:
            from agent.core import agent
            yield agent
            return
        yield build_agent(session_id=session_id, actor_id=actor_id)
        return
    with use_agent(session_id=session_id, actor_id=actor_id) as agent:
        yield agent


def _selfcheck(*, session_id: str = "", actor_id: str = "") -> dict:
    """Report registered tools and runtime configuration for verification."""
    bedrock_agentcore_version = _bedrock_agentcore_version()
    try:
        with _request_agent(session_id=session_id, actor_id=actor_id) as agent:
            model = _observe_model(agent)
            conversation_manager = _observe_conversation_manager(agent)
            memory = _observe_memory(agent)
            conversation_integrity = _observe_conversation_integrity(agent)
            registered = sorted(agent.tool_registry.get_all_tools_config().keys())
    except Exception as e:
        return {
            "tools": [],
            "bedrock_agentcore_version": bedrock_agentcore_version,
            "model": {"status": "unknown", "model_id": None},
            "conversation_manager": None,
            "memory": {
                "status": "degraded",
                "reason": f"agent initialization failed: {type(e).__name__}: {e}",
                "configuration_status": "unknown",
                "mode": None,
                "runtime_retrieval_namespaces": [],
                "session_manager_attached": False,
                "session_manager_type": None,
                "memory_id_present": False,
            },
            "conversation_integrity": {
                "status": "unknown",
                "reason": (
                    "conversation integrity was not observed because "
                    f"agent initialization failed: {type(e).__name__}: {e}"
                ),
                "previous_message_count": None,
                "current_message_count": None,
            },
            "limits": _EXECUTION_LIMITS,
            "errors": [f"agent 초기화 실패: {type(e).__name__}: {e}"],
        }
    return {
        "tools": registered,
        "bedrock_agentcore_version": bedrock_agentcore_version,
        "model": model,
        "conversation_manager": conversation_manager,
        "memory": memory,
        "conversation_integrity": conversation_integrity,
        "limits": _EXECUTION_LIMITS,
        "errors": [],
    }


def _tool_call(
    tool: str,
    arguments: dict,
    *,
    session_id: str,
    actor_id: str,
) -> dict:
    """Call one registered tool directly, without asking the model to choose it."""
    with _request_agent(session_id=session_id, actor_id=actor_id) as agent:
        if tool not in _PROBEABLE_READ_TOOLS:
            raise ValueError(f"READ probe로 허용되지 않은 도구: {tool}")
        registered = agent.tool_registry.get_all_tools_config()
        if tool not in registered:
            raise ValueError(f"등록되지 않은 도구: {tool}")
        result = getattr(agent.tool, tool)(
            record_direct_tool_call=False,
            **arguments,
        )
        return _tool_probe_payload(result, tool=tool)


def _authorization_probe(tool: str, endpoint: str, arguments: dict) -> dict:
    """Call one baked safe negative-control operation through the real Gateway."""
    if tool not in _AUTHORIZATION_PROBE_TOOLS:
        raise ValueError(f"인가 probe로 승인되지 않은 도구: {tool}")
    if endpoint not in _GATEWAY_ENDPOINTS:
        raise ValueError("인가 probe endpoint가 승인된 Gateway와 일치하지 않아요")
    from agent.tools import probe_gateway_authorization

    return probe_gateway_authorization(
        tool=tool,
        endpoint=endpoint,
        arguments=arguments,
    )


def handle_jsonrpc(
    body: dict,
    *,
    run=None,
    trace_headers: dict[str, str] | None = None,
    session_id: str = "",
    actor_id: str = "",
) -> dict:
    req_id = body.get("id")
    if body.get("jsonrpc") != "2.0":
        return _error(req_id, -32600, "jsonrpc 필드가 \\'2.0\\'이어야 해요")
    method = body.get("method", "")
    params = body.get("params", {})
    agora_context = (
        params.get("agoraContext")
        if isinstance(params, dict)
        else None
    )
    payload_actor_id = (
        agora_context.get("actorId")
        if isinstance(agora_context, dict)
        else None
    )

    if isinstance(payload_actor_id, str) and payload_actor_id:
        actor_id = payload_actor_id

    if method == "agora/selfcheck":

        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": _selfcheck(session_id=session_id, actor_id=actor_id),
        }
    if method == "agora/tool-call":
        tool = params.get("tool") if isinstance(params, dict) else None
        arguments = params.get("arguments") if isinstance(params, dict) else None
        if not isinstance(tool, str) or not isinstance(arguments, dict):
            return _error(req_id, -32602, "tool과 arguments가 필요해요")
        try:
            result = _tool_call(
                tool,
                arguments,
                session_id=session_id,
                actor_id=actor_id,
            )
        except ValueError as e:
            return _error(req_id, -32602, str(e))
        except Exception as e:
            return _error(
                req_id,
                -32603,
                f"도구 호출 실패: {_exception_reason(e)}",
            )
        return {"jsonrpc": "2.0", "id": req_id, "result": result}
    if method == "agora/authorization-probe":
        tool = params.get("tool") if isinstance(params, dict) else None
        endpoint = params.get("endpoint") if isinstance(params, dict) else None
        arguments = params.get("arguments") if isinstance(params, dict) else None
        if (
            not isinstance(tool, str)
            or not isinstance(endpoint, str)
            or not isinstance(arguments, dict)
        ):
            return _error(req_id, -32602, "tool, endpoint, arguments가 필요해요")
        try:
            result = _authorization_probe(tool, endpoint, arguments)
        except ValueError as e:
            return _error(req_id, -32602, str(e))
        except Exception as e:
            return _error(
                req_id,
                -32603,
                f"Gateway 인가 probe 실패: {_exception_reason(e)}",
            )
        return {"jsonrpc": "2.0", "id": req_id, "result": result}
    if method == "message/send":
        text = _extract_text(params)
        injected = run is not None
        if run is None:
            from agent.core import run_agent as run
        try:

            reply = (
                run(text)
                if injected and not (session_id or actor_id)
                else run(text, session_id=session_id, actor_id=actor_id)
            )
        except Exception as e:
            user_token_reason = getattr(
                e,
                "_agora_user_token_reason",
                None,
            )
            if user_token_reason in _USER_TOKEN_ERROR_REASONS:
                log.error("message/send failed: %s", user_token_reason)
                response = _error(
                    req_id,
                    _USER_TOKEN_ERROR_CODE,
                    _USER_TOKEN_ERROR_MESSAGE,
                )
                response["error"]["data"] = {
                    "reason": user_token_reason,
                }
            else:
                reason = _exception_reason(e)
                log.error("message/send failed: %s", reason)
                response = _error(
                    req_id,
                    -32603,
                    f"모델 호출 실패: {reason}",
                )
            usage = _usage_metadata(getattr(e, "_agora_usage", None))
            if usage is not None:
                response["error"].setdefault("data", {})["metadata"] = {
                    "agora": {"usage": usage}
                }
            return response
        metadata = None
        if isinstance(reply, dict):
            text_reply = str(reply.get("text", ""))
            usage = _usage_metadata(reply.get("usage"))
        else:
            text_reply = str(reply)
            usage = _usage_metadata(getattr(reply, "usage", None))
        if usage is not None:
            metadata = {"agora": {"usage": usage}}
        message = {
            "role": "agent",
            "parts": [{"kind": "text", "text": text_reply}],
        }
        if metadata is not None:
            message["metadata"] = metadata
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "status": {"state": "completed"},
                "message": message,
            },
        }
    return _error(req_id, -32601, f"지원하지 않는 method: {method!r}")


def _extract_text(params: dict) -> str:
    try:
        parts = params["message"]["parts"]
        return " ".join(p.get("text", "") for p in parts if p.get("kind") == "text" or p.get("type") == "text").strip()
    except (KeyError, TypeError):
        return "(내용 없음)"


def _error(req_id, code: int, message: str) -> dict:
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}}
'''.replace(
        "@@ERROR_HELPERS@@", error_helpers_py
    ).replace(
        # selfcheck는 Gateway가 붙인 `{target}___{op}` tool과 비교하므로 정규화된
        # target name을 기대치로 써야 해요(결함 #10).
        "@@EXPECTED_MCP@@",
        ", ".join(
            repr(expected)
            for m in mcps
            for expected in (
                [
                    (
                        gateway_tool_name(
                            _target_name(m, operation),
                            operation,
                        ),
                        gateway_tool_names(
                            _target_name(m, operation),
                            operation,
                        ),
                        True,
                    )
                    for operation in m.operations
                ]
                or [
                    (
                        _target_name(m),
                        gateway_tool_prefixes(_target_name(m)),
                        False,
                    )
                ]
            )
        ),
    ).replace("@@EXPECTED_SKILLS@@", ", ".join(repr(s.name) for s in skills)).replace(
        "@@PROBEABLE_READ_TOOLS@@",
        ", ".join(
            repr(tool_name)
            for mcp in mcps
            for operation in mcp.operations
            if mcp.operation_sensitivities.get(operation, "").strip().upper()
            == "READ"
            for tool_name in gateway_tool_names(
                _target_name(mcp, operation),
                operation,
            )
        ),
    ).replace(
        "@@AUTHORIZATION_PROBE_TOOLS@@",
        ", ".join(
            repr(tool_name)
            for mcp in mcps
            for operation in mcp.authorization_probe_operations
            for tool_name in gateway_tool_names(
                _target_name(mcp, operation),
                operation,
            )
        ),
    ).replace(
        "@@GATEWAY_ENDPOINTS@@",
        ", ".join(
            repr(endpoint)
            for endpoint in dict.fromkeys(
                mcp.endpoint for mcp in mcps if mcp.endpoint
            )
        ),
    ).replace(
        "@@DECLARED_MEMORY_MODE@@", repr(memory["mode"])
    ).replace("@@EXECUTION_LIMITS@@", repr(execution_limits))

    limits_py = '''"""Enforce the configured number of completed tool batches."""
from strands.hooks import HookProvider
from strands.hooks.events import AfterToolsEvent, BeforeInvocationEvent

_COUNTER_KEY = "agora_iteration_count"


class IterationLimitHook(HookProvider):
    def __init__(self, *, max_iterations: int):
        if max_iterations < 1:
            raise ValueError("max_iterations must be positive")
        self.max_iterations = max_iterations

    def register_hooks(self, registry, **_kwargs) -> None:
        registry.add_callback(BeforeInvocationEvent, self._before_invocation)
        registry.add_callback(AfterToolsEvent, self._after_tools)

    def _before_invocation(self, event: BeforeInvocationEvent) -> None:
        event.invocation_state[_COUNTER_KEY] = 0

    def _after_tools(self, event: AfterToolsEvent) -> None:
        # Count completed tool batches, before the model processes their results.

        count = int(event.invocation_state.get(_COUNTER_KEY, 0)) + 1
        event.invocation_state[_COUNTER_KEY] = count
        if count >= self.max_iterations:
            unit = "tool batch" if self.max_iterations == 1 else "tool batches"
            event.end_turn = (
                "Agent stopped because it reached the configured "
                f"max_iterations limit ({self.max_iterations} {unit})."
            )
'''

    # A2A 0.3 스키마: skill 항목마다 id·name·description·tags 필수(등재 거부 방지).
    # protocolVersion도 0.3.0이어야 registry가 수용해요(실측 2026-07-24).
    agent_card = {
        "name": spec.name,
        "description": spec.description,
        "version": "1.0.0",
        "protocolVersion": "0.3.0",
        "skills": [
            {
                "id": t.name,
                "name": t.name,
                "description": t.description or f"{t.name} 도구",
                "tags": [t.kind],
            }
            for t in spec.tools
        ],
    }
    # mcpAssets.name은 카탈로그에 등록된 MCP 이름과 정확히 같아야 해요 — 배포가 이 이름으로
    # 승인된 최신 MCP record를 해석(record.name == name)해 실제 Gateway endpoint를 주입해요.
    # assetId를 고정하지 않아 MCP 재등록(새 record)에도 견고해요(name 기반 resolution).
    # endpoint는 그 MCP의 Gateway 주소이고 operations는 선택된 operation 목록이에요.
    agora_policy = {
        "version": 2,
        "memory": memory,
        "builtinTools": [],
        # IH-101 re-enable after compatible extras: "builtinTools": builtin_tools,
        "mcpAssets": [
            {
                "name": tool.name,
                "endpoint": tool.endpoint,
                "operations": list(tool.operations),
            }
            for tool in mcps
        ],
    }
    if conversation_manager:
        manager_name = conversation_manager[0]
        agora_policy["conversationManager"] = {
            "name": manager_name,
            "parameters": (
                {"window_size": truncation["window_size"]}
                if manager_name == "SlidingWindowConversationManager"
                else {}
            ),
        }

    if spec.language == "ko":
        memory_readme = """
## 관리형 메모리

관리형 메모리를 선택했습니다. 로컬에서는 메모리 없이 대화하며, 메모리는
Agora에 배포한 뒤 Playground에서 확인할 수 있습니다. 배포 시 공급되는
`AGORA_MEMORY_ID`, 검증된 세션 ID와 IAM 권한이 필요합니다.

새로 생성한 Agora Memory 리소스를 지원합니다. 기존 메모리 마이그레이션과
Guardrail 삭제 처리는 Runtime 권한 경계에서 허용하지 않는 `DeleteEvent`를
요구하므로 지원하지 않습니다.
""" if managed_memory else ""
        readme = f'''# {spec.name}

Agent Initializr로 생성한 Strands 에이전트입니다. A2A JSON-RPC 서버는 포트 9000을 사용합니다.

## 파일 구조

- `main.py`: A2A 서버 진입점
- `agent/core.py`: 모델, 프롬프트, 도구 구성
- `agent/handler.py`: A2A 요청 처리
- `agent/tools.py`: Skill 및 MCP 도구 로딩
- `system_prompt.md`: 에이전트 지침. 필요에 맞게 수정하세요.

## 로컬 실행

```bash
pip install -r requirements.txt
python main.py
```

로컬 주소는 `http://127.0.0.1:9000`입니다. Agora 관리형 배포에서는 Runtime 환경에
`AGORA_BIND_HOST=0.0.0.0`을 주입합니다.

## 로그와 의존성

모델 응답, 추론 내용, 도구 입력은 기본 콜백 로그에 기록하지 않습니다.
로그에는 도구 호출 횟수와 선언된 도구명만 기록합니다.
`requirements.txt`는 직접·간접 의존성 버전과 다운로드 해시를 고정합니다.

## MCP 인증 설정

개발 자격증명을 포함해 다운로드했다면 `.env`가 제공됩니다. 코드만 다운로드했다면
`.env.example`을 `.env`로 복사하고 다음 세 값을 설정하세요.

| 환경변수 | 용도 |
| --- | --- |
| `AGORA_DEV_CREDENTIAL` | Agora에서 발급한 로컬 개발 자격증명 |
| `AGORA_DEV_TOKEN_URL` | 자격증명을 Gateway 접근 토큰으로 교환 |
| `AGORA_DEV_CALL_HANDLE_URL` | 호출마다 새로운 호출 핸들 발급 |

Gateway 토큰과 호출 핸들이 모두 필요합니다. 호출 핸들은 캐시하지 마세요.
자격증명이 만료되거나 폐기되면 Initializr에서 다시 발급받으세요.
`.env`에는 자격증명이 포함되므로 버전 관리에 넣지 마세요.

`COGNITO_*` 변수는 별도 OAuth 자격증명을 사용하는 대안입니다. 이 경우에도
호출 핸들이 필요합니다. 배포 환경에서는 로컬 개발 자격증명으로 대체하지 않습니다.

## 배포

Agora 카탈로그의 등록 화면에서 Agent 소스 배포로 이 폴더를 업로드하세요.
AgentCore Runtime에 A2A 서비스로 배포됩니다. 로컬 개발 자격증명은 READ 범위로
제한되며, 쓰기 도구는 배포 환경에서 필요한 승인을 받은 뒤 사용하세요.
{memory_readme}'''
    else:
        memory_readme = """
## Managed memory

Managed memory is enabled. Local conversations run without persistent memory.
Deploy through Agora and use Playground to verify memory behavior. Memory requires
the deployed `AGORA_MEMORY_ID`, a verified session ID, and IAM permissions.

Newly provisioned Agora Memory resources are supported. Legacy memory migration
and Guardrail redaction are unsupported because they require `DeleteEvent`, which
the Runtime permission boundary denies.
""" if managed_memory else ""
        readme = f'''# {spec.name}

A Strands agent generated by Agent Initializr. The A2A JSON-RPC server listens on port 9000.

## Project structure

- `main.py`: A2A server entry point
- `agent/core.py`: Model, prompt, and tool configuration
- `agent/handler.py`: A2A request handling
- `agent/tools.py`: Skill and MCP tool loading
- `system_prompt.md`: Agent instructions. Customize as needed.

## Local development

```bash
pip install -r requirements.txt
python main.py
```

The local address is `http://127.0.0.1:9000`. Agora managed deployments set
`AGORA_BIND_HOST=0.0.0.0` in the Runtime environment.

## Logging and dependencies

The default callback does not log model responses, reasoning, or tool arguments.
It records tool counts and declared tool names only. `requirements.txt` pins
both direct and transitive versions and requires verified download hashes.

## MCP authentication

Downloads that include development credentials provide a `.env` file. For a
code-only download, copy `.env.example` to `.env` and configure these three values.

| Variable | Purpose |
| --- | --- |
| `AGORA_DEV_CREDENTIAL` | Local development credential issued by Agora |
| `AGORA_DEV_TOKEN_URL` | Exchange the credential for a Gateway access token |
| `AGORA_DEV_CALL_HANDLE_URL` | Issue a fresh call handle for each invocation |

Both a Gateway token and a call handle are required. Do not cache call handles.
Reissue expired or revoked credentials through Initializr.
Keep `.env` out of version control because it contains credentials.

The `COGNITO_*` variables provide an alternative using separate OAuth credentials.
A call handle is still required. Deployed agents never fall back to local development credentials.

## Deployment

Upload this folder through the Agent source deployment option in the Agora catalog.
Agora deploys it to AgentCore Runtime as an A2A service. Local development credentials
are limited to READ operations; use write tools in a deployed environment after approval.
{memory_readme}'''

    # 패키지 import 시 로컬 .env를 os.environ에 주입해요. agent.tools가 모듈 로드 시점에
    # os.environ을 읽으므로 그 전에(패키지 import 시) 실행돼야 해서 __init__에 둬요.
    #
    # 배포 런타임에서는 `AGORA_DEV_*` 를 **건너뛰어요**. 예전 주석은 "배포엔 .env가 없어
    # no-op" 이라고 단정했는데, 그 근거를 실제로 확인해 보니 이유가 달랐어요.
    #
    # 지금 루트 `.env` 가 컨테이너에 안 들어가는 건 codezip 빌드가 `cp -r ./* package/` 를
    # 쓰고 `./*` 가 dotfile 을 매치하지 않아서예요(`infra/lib/runtime-deploy/build-pipeline.ts`).
    # 설계가 아니라 glob 동작에 기댄 우연이에요. 소스에 Dockerfile 이 있으면 container 분기가
    # 빌드 컨텍스트를 통째로 넣으니 그 우연도 없어요.
    #
    # 그래서 이 층을 둬요. `.env` 가 어떤 경로로든 들어와도 배포 런타임에서는 dev 크리덴셜을
    # 읽지 않아요 — 읽으면 Identity 실패 시 내려받은 사람의 신원으로 호출이 나가요.
    #
    # `_deployed_runtime()` 는 agent.tools 에도 같은 이름으로 있어요. 여기서 import 하지
    # 않고 복제하는 이유: agent.tools 는 모듈 로드 시점에 os.environ 을 읽으니, 주입 **전에**
    # 그걸 import 하면 순서가 뒤집혀요.
    agent_init_py = (
        '"""Load local environment defaults before importing agent tools."""\n'
        "from __future__ import annotations\n\n"
        "import os\n"
        "import pathlib\n\n\n"
        "from agent.logging_config import configure_logging\n\n\n"
        "def _deployed_runtime() -> bool:\n"
        '    """Detect deployed runtimes, including legacy identity configuration."""\n'
        '    if os.environ.get("AGORA_RUNTIME_ENV") == "deployed":\n'
        "        return True\n"
        "    return bool(\n"
        '        os.environ.get("AGORA_OAUTH_PROVIDER_NAME")\n'
        '        and os.environ.get("AGORA_WORKLOAD_IDENTITY_NAME")\n'
        "    )\n\n\n"
        "def _load_dotenv() -> None:\n"
        '    env_path = pathlib.Path(__file__).resolve().parent.parent / ".env"\n'
        "    if not env_path.exists():\n"
        "        return\n"
        "    deployed = _deployed_runtime()\n"
        '    for raw in env_path.read_text(encoding="utf-8").splitlines():\n'
        "        line = raw.strip()\n"
        '        if not line or line.startswith("#") or "=" not in line:\n'
        "            continue\n"
        '        key, _, value = line.partition("=")\n'
        "        key = key.strip()\n"
        "        if deployed and key.startswith(\"AGORA_DEV_\"):\n"
        "            # Never load local development credentials in a deployed runtime.\n"
        "            continue\n"
        "        if key and key not in os.environ:\n"
        "            os.environ[key] = value.strip().strip('\"').strip(\"'\")\n\n\n"
        "_load_dotenv()\n"
        "configure_logging()\n"
    )
    files: dict[str, bytes] = {
        ".gitignore": b"__pycache__/\n*.pyc\n.env\n.venv/\n",
        ".env.example": (
            f"AWS_REGION=us-east-1\nBEDROCK_MODEL_ID={model_id}\n"
            "\n# Optional local MCP bindings; leave empty to use generated bindings.\n"
            "AGORA_MCP_ASSETS=\n"
            "\n# Local development credentials issued by Agora. Configure all three values.\n"
            "AGORA_DEV_TOKEN_URL=\nAGORA_DEV_CALL_HANDLE_URL=\n"
            "AGORA_DEV_CREDENTIAL=\n"
            "\n# Alternative local Gateway OAuth credentials. A call handle is still required.\n"
            "COGNITO_TOKEN_URL=\nCOGNITO_CLIENT_ID=\nCOGNITO_CLIENT_SECRET=\nCOGNITO_SCOPE=\n"
        ).encode(),
        "README.md": readme.encode(),
        "agent-card.json": _json_bytes(agent_card),
        # Ship the same tested, hashed dependency closure to preview, download,
        # and deployment. Dependencies are updated explicitly in the input file.
        "requirements.txt": package_files(__package__).joinpath(
            "runtime-requirements.txt",
        ).read_bytes(),
        "main.py": main_py.encode(),
        "system_prompt.md": spec.system_prompt.encode(),
        "agent/__init__.py": agent_init_py.encode(),
        "agent/callback_handler.py": callback_handler_py.encode(),
        "agent/logging_config.py": logging_config_py.encode(),
        "agent/core.py": core_py.encode(),
        "agent/handler.py": handler_py.encode(),
        "agent/tools.py": tools_py.encode(),
        "agora-policy.json": _json_bytes(agora_policy),
    }
    if max_iterations is not None:
        files["agent/limits.py"] = limits_py.encode()
    # 선택한 skill 본문을 생성물에 구워요. 컨테이너에 Agora API base URL이 없어서
    # 런타임에 받아올 수 없거든요(주입 env는 OAuth 3개뿐).
    from ..catalog.registry.aws_mapping import ensure_frontmatter
    for tool, dirname in zip(skills, skill_dirs):
        md = ensure_frontmatter(
            tool.skill_markdown or "", name=tool.name, description=tool.description)
        files[f"skills/{dirname}/SKILL.md"] = md.encode()
    return files


def scaffold_with_dev_environment(
    files: dict[str, bytes],
    *,
    token_url: str,
    call_handle_url: str,
    credential: str,
    mcp_assets: list[dict],
) -> dict[str, bytes]:
    """Return a zip-only copy with the one-time dev credential baked into .env.

    `call_handle_url` 이 없으면 로컬에서 도구를 부를 수 없어요 — interceptor 가 모든
    `tools/call` 에 handle 을 요구하는데, 로컬엔 그걸 얻을 다른 경로가 없거든요.
    """
    out = dict(files)
    example = files[".env.example"].decode("utf-8")
    values = {
        "AGORA_MCP_ASSETS": json.dumps(
            mcp_assets, ensure_ascii=False, separators=(",", ":")
        ),
        "AGORA_DEV_TOKEN_URL": token_url,
        "AGORA_DEV_CALL_HANDLE_URL": call_handle_url,
        "AGORA_DEV_CREDENTIAL": credential,
    }
    lines = []
    for line in example.splitlines():
        key, separator, _ = line.partition("=")
        if separator and key in values:
            lines.append(f"{key}={values[key]}")
        else:
            lines.append(line)
    out[".env"] = ("\n".join(lines) + "\n").encode("utf-8")
    return out


def scaffold_to_tree(files: dict[str, bytes]) -> list[dict]:
    """평탄 경로 딕셔너리를 EXPLORE용 중첩 FileNode 트리로 바꿔요."""
    root: list[dict] = []
    dirs: dict[str, dict] = {}

    def _ensure_dir(path: str) -> list[dict]:
        if path == "":
            return root
        if path in dirs:
            return dirs[path]["children"]
        parent, _, name = path.rpartition("/")
        node = {"name": name, "path": path, "kind": "dir", "children": []}
        dirs[path] = node
        _ensure_dir(parent).append(node)
        return node["children"]

    for path in sorted(files):
        parent, _, name = path.rpartition("/")
        _ensure_dir(parent).append({
            "name": name, "path": path, "kind": "file",
            "content": files[path].decode("utf-8", errors="replace"),
        })
    return root


def scaffold_to_zip(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for path in sorted(files):
            zf.writestr(path, files[path])
    return buf.getvalue()


def _json_bytes(obj: dict) -> bytes:
    return json.dumps(obj, ensure_ascii=False, indent=2).encode("utf-8")
