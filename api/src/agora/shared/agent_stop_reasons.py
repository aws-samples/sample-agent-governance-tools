"""agent 가 왜 턴을 끝냈는지 — **플랫폼이 소유한 닫힌 slug 집합** (MO-39 · ADR-0113).

## 왜 이 모듈이 따로 있나

생성 agent 는 Agora 코드를 import 하지 않는 **독립 산출물**이에요. 그래서 중단 사유를
문자열로 실어 보낼 수밖에 없어요. 그 문자열을 화면에 그대로 올리면 ADR-0113 위반이에요
(대상이 보낸 임의 문자열이 사용자에게 도달해요). 여기서 **아는 값의 집합**을 정하고,
포털이 exact match 로 거른 뒤 화면이 **자기 카탈로그에서** 문장을 렌더해요.

## 두 출처를 갈라요

`stop_reason` 은 **Strands 가 소유**해요 (`strands.types.event_loop.StopReason`).
값이 12개인 닫힌 Literal 이라 그대로 allowlist 로 쓸 수 있어요. agent 작성자가 정하는
값이 아니라서 안전해요.

`limit_hit` 은 **Agora 가 소유**해요. 생성 scaffold 의 `IterationLimitHook` 이 붙이는
값이에요.

⚠️ **iteration 한도는 「오류」가 아니에요.** 실측 2026-09-09: `IterationLimitHook` 은 예외를
던지지 않고 `event.end_turn` 에 영어 문장을 넣어요. 그래서 턴은 **정상 종료**하고 그 문장이
agent 의 답변으로 나가요. 오류로 그리면 거짓이고, 그냥 두면 사용자는 왜 답이 끊겼는지 몰라요.
그래서 **중단 사유**로 실어요.
"""

from __future__ import annotations

from typing import Final

__all__ = [
    "AGORA_LIMIT_HITS",
    "STRANDS_STOP_REASONS",
    "known_limit_hit",
    "known_stop_reason",
]

#: `strands.types.event_loop.StopReason` 의 값 전부 (strands 2026-09-09 설치본에서 확인).
#:
#: ⚠️ **여기를 손으로 늘리지 마세요.** 라이브러리가 값을 더하면
#: `tests/test_agent_stop_reasons.py` 가 설치본과 대조해 빨강이 돼요 — 기대값의 소유자가
#: 우리가 아니라 strands 여야 자기검증이 아니에요(ADR-0037 §4).
STRANDS_STOP_REASONS: Final[frozenset[str]] = frozenset(
    {
        "cancelled",
        "checkpoint",
        "content_filtered",
        "end_turn",
        "guardrail_intervened",
        "interrupt",
        "limit_output_tokens",
        "limit_total_tokens",
        "limit_turns",
        "max_tokens",
        "stop_sequence",
        "tool_use",
    }
)

#: Agora 가 붙이는 한도 도달 사유. 지금은 하나예요.
#:
#: `iteration_limit` — 생성 scaffold 의 `IterationLimitHook` 이 설정된 `max_iterations`
#: 에 도달해서 도구 배치를 더 돌리지 않고 턴을 끝냈어요.
AGORA_LIMIT_HITS: Final[frozenset[str]] = frozenset({"iteration_limit"})


def known_stop_reason(value: object) -> str:
    """아는 `stop_reason` 만 통과시켜요. 모르면 빈 문자열이에요.

    빈 문자열을 돌려주는 이유: 모르는 값을 화면에 올리면 agent 가 보낸 임의 문자열이
    사용자에게 도달해요(ADR-0113). 호출부는 「없음」으로 처리하고 개수만 세요.
    """
    return value if isinstance(value, str) and value in STRANDS_STOP_REASONS else ""


def known_limit_hit(value: object) -> str:
    """아는 한도 사유만 통과시켜요. 모르면 빈 문자열이에요."""
    return value if isinstance(value, str) and value in AGORA_LIMIT_HITS else ""
