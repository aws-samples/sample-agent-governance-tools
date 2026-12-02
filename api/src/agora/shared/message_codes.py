"""사용자에게 보이는 시스템·오류 메시지의 코드 레지스트리.

**왜 코드인가.** 포털이 한국어·영어 두 로케일을 지원함(2026-09-09). 백엔드가 한국어 문장을
내려주면 그 문장은 어느 로케일에서도 한국어임 — 영어 화면에 한국어 오류가 섞임. 백엔드는
로케일을 모르는 편이 낫고(쿠키는 브라우저 쪽 사실이며 인터셉터·배치 경로에는 브라우저가
아예 없음), 문장은 화면을 그리는 쪽이 소유하는 편이 맞음.

그래서 계약은 이것 하나임::

    {"code": "<코드>", "params": {...}, "message": "<한국어 폴백>"}

- ``code``  — 플랫폼이 소유한 안정 식별자. 웹이 이 코드로 자기 카탈로그에서 문장을 찾음.
- ``params`` — 문장에 꽂히는 값. 웹이 ICU 로 렌더함.
- ``message`` — 한국어 폴백. 코드를 모르는 화면과 API 직접 호출자를 위해 남김.

**AGENTS.md 의 「플랫폼이 소유한 slug 를 실어 보내고 문장은 내 표에서 렌더한다」와 같은
규칙임**(ADR-0113). 그 규칙이 생긴 사고가 이 형태의 근거임 — Gateway 인터셉터가
「호출한 사람에게 이 도구 권한이 없어요」라고 말했는데 포털에는
``{"error_type": "dict", "status": "error"}`` 가 떴음. 문장이 두 번 버려졌기 때문임.

**범위 (헤일리님 결정, 2026-09-09).** 사전 정의된 메시지가 대상임. 데이터는 대상이 아님 —
등록자가 입력한 자산 이름·설명, 백엔드가 만든 데이터는 그대로 둠. 도메인 예외가
``str(e)`` 로 detail 에 실려 나가는 경로(라우터 69곳)는 이번 범위가 아니고, 코드가 없으면
``message`` 폴백으로 지금과 똑같이 동작함.

⚠️ **코드를 지우거나 이름을 바꾸면 그 화면의 문장이 사라짐.** 웹 카탈로그가 코드로
찾으므로, 이름을 바꾸려면 웹 ``messages/{ko,en}/messageCodes.json`` 을 같은 변경에서 고쳐야
함. ``api/message-codes.json`` 을 다시 내보내는 것과, 웹의 대조 게이트가 그것을 강제함.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Final, Mapping

__all__ = [
    "MESSAGE_CODES",
    "MessageCodeSpec",
    "error_detail",
    "known_code",
    "message_code_catalog",
]


@dataclass(frozen=True)
class MessageCodeSpec:
    """한 메시지 코드의 정의.

    ``params`` 를 굳이 적어 두는 이유 — 웹 카탈로그의 ICU 인자와 이름이 어긋나면 그 로케일에서
    값이 조용히 사라짐. 내보낸 JSON 에 인자 이름이 함께 실려서 웹 게이트가 대조함.
    """

    code: str
    ko: str
    """한국어 폴백. 코드를 모르는 소비자가 읽는 문장이라 그대로 사람이 읽을 수 있어야 함."""
    params: tuple[str, ...] = ()
    """이 메시지가 받는 인자 이름. 없으면 빈 튜플."""
    note: str = ""
    """코드를 언제 쓰는지. 다음 사람이 같은 뜻의 코드를 또 만들지 않게 하는 용도."""


def _spec(code: str, ko: str, *, params: tuple[str, ...] = (), note: str = "") -> MessageCodeSpec:
    return MessageCodeSpec(code=code, ko=ko, params=params, note=note)


# ---------------------------------------------------------------------------
# 코드 레지스트리
#
# 이름 규칙: `<도메인>.<사건>`. 도메인은 소유한 domains/ 이름을 따름.
# 문장은 화면에 그대로 나가므로 사람이 읽는 한국어로 씀(해요체).
#
# 새 코드를 더할 때:
#   1) 아래에 항목을 추가
#   2) `uv run python -m agora.shared.message_codes` 로 api/message-codes.json 갱신
#   3) 웹 `messages/ko/messageCodes.json` · `messages/en/messageCodes.json` 에 같은 키 추가
#   위 3을 빠뜨리면 웹의 `messageCodeCatalog.test.ts` 가 빨개짐.
# ---------------------------------------------------------------------------

_SPECS: Final[tuple[MessageCodeSpec, ...]] = (
    # ── 공통 ────────────────────────────────────────────────────────────────
    _spec(
        "common.unexpected",
        "요청을 처리하지 못했어요.",
        note="원인을 특정하지 못한 실패. 더 구체적인 코드가 있으면 그것을 쓸 것.",
    ),
    _spec(
        "common.forbidden",
        "이 작업을 할 권한이 없어요.",
    ),
    _spec(
        "common.not_found",
        "요청한 대상을 찾을 수 없어요.",
    ),
    _spec(
        "common.conflict_stale_read",
        "다른 변경이 먼저 반영됐어요. 최신 상태를 다시 불러온 뒤 시도해 주세요.",
        note="낙관적 동시성 충돌. 사용자가 새로 읽고 다시 하면 되는 경우.",
    ),
    _spec(
        "common.field_required",
        "수정할 필드를 하나 이상 지정해야 해요.",
    ),
    # ── 자산 등록·카탈로그 ──────────────────────────────────────────────────
    _spec(
        "catalog.asset_not_found",
        "자산을 찾을 수 없어요.",
    ),
    _spec(
        "catalog.version_not_found",
        "{version} 버전을 찾을 수 없어요.",
        params=("version",),
    ),
    _spec(
        "catalog.install_target_unsupported",
        "{target} 에는 설치 명령을 만들 수 없어요.",
        params=("target",),
    ),
    _spec(
        "catalog.name_taken",
        "「{name}」 은 이미 있는 자산 이름이에요. 다른 이름을 써 주세요.",
        params=("name",),
    ),
    _spec(
        "catalog.source_contains_secrets",
        "소스에 자격증명으로 보이는 파일이 있어 등록을 멈췄어요: {files}",
        params=("files",),
        note="등록 전 시크릿 게이트. 파일 목록을 params.files 로 넘김.",
    ),
    _spec(
        "catalog.model_unsupported",
        "지원하지 않는 모델이에요: {model}",
        params=("model",),
    ),
    # ── MCP ─────────────────────────────────────────────────────────────────
    _spec(
        "mcp.descriptor_unavailable",
        "MCP descriptor를 찾을 수 없어 승인할 수 없어요.",
    ),
    _spec(
        "mcp.descriptor_unobservable",
        "MCP descriptor를 관측할 수 없어 승인할 수 없어요.",
        note="관측 실패는 부재가 아님 — 「없음」으로 렌더하지 말 것.",
    ),
    _spec(
        "mcp.descriptor_version_mismatch",
        "MCP descriptor 버전이 권한 신청과 달라 승인할 수 없어요.",
    ),
    _spec(
        "mcp.endpoint_unreachable",
        "MCP endpoint에 연결하지 못했어요: {endpoint}",
        params=("endpoint",),
    ),
    _spec(
        "mcp.upstream_endpoint_unknown",
        "업스트림 MCP endpoint를 알 수 없어 도구 목록을 다시 읽을 수 없어요.",
    ),
    _spec(
        "mcp.tool_not_in_ledger",
        "원장에 없는 도구 이름이에요: {tool}",
        params=("tool",),
    ),
    # ── 도구 인가 (agent 도구 승인 · 사용자 권한 부여) ──────────────────────
    _spec(
        "authorization.tool_not_approved",
        "이 도구는 아직 승인되지 않았어요.",
    ),
    _spec(
        "authorization.tool_pending_approval",
        "이 도구는 관리자 승인 대기 중이에요. 승인되면 바로 호출할 수 있어요.",
    ),
    _spec(
        "authorization.human_grant_missing",
        "호출한 사람에게 이 도구 권한이 없어요.",
    ),
    _spec(
        "authorization.group_not_authorizable",
        "「{group}」 그룹에는 권한을 줄 수 없어요.",
        params=("group",),
    ),
    _spec(
        "authorization.request_justification_required",
        "이 도구는 신청 사유를 함께 적어야 해요.",
    ),
    _spec(
        "authorization.shared_policy_write_blocked",
        "Gateway 정책을 쓸 수 없어 승인을 멈췄어요. 관리자에게 알려 주세요.",
        note="공유 정책 완전성 게이트가 막은 경우. 사용자가 스스로 풀 수 없음.",
    ),
    # ── 도메인 규칙 (Cedar) ─────────────────────────────────────────────────
    _spec(
        "domain_rule.invalid",
        "도메인 규칙을 저장할 수 없어요: {reason}",
        params=("reason",),
        note="reason 은 이미 사람이 읽는 문장이라 그대로 실어 보냄. 차차 코드로 쪼갤 대상.",
    ),
    _spec(
        "domain_rule.action_unrestricted",
        "action을 제한하지 않는 permit이 살아 있어 이 Gateway의 모든 도구가 이미 허용돼요.",
    ),
    _spec(
        "domain_rule.tool_unknown",
        "이 Gateway에 없는 도구를 가리켜요: {tool}",
        params=("tool",),
    ),
    # ── 배포 ────────────────────────────────────────────────────────────────
    _spec(
        "deploy.runtime_name_taken",
        "「{name}」 이름의 에이전트가 이미 배포돼 있어요. 다른 이름으로 바꿔 주세요.",
        params=("name",),
    ),
    _spec(
        "deploy.name_invalid",
        "「{name}」 에는 쓸 수 없는 문자가 있어요.",
        params=("name",),
    ),
    _spec(
        "deploy.verify_tools_failed",
        "도구 동작 검증에 실패했어요.",
    ),
    _spec(
        "deploy.verify_selfcheck_unsupported",
        "agora/selfcheck를 지원하지 않아 등록 도구를 관측할 수 없어요.",
        note="관측 불가. 「검증 통과」로 렌더하지 말 것.",
    ),
    _spec(
        "deploy.verify_timeout",
        "검증 시간이 지나 결과를 관측하지 못했어요.",
    ),
    _spec(
        "deploy.source_upload_expired",
        "업로드 세션이 만료됐어요. 소스를 다시 올려 주세요.",
    ),
    # ── Playground 호출 ─────────────────────────────────────────────────────
    _spec(
        "playground.invoke_failed",
        "에이전트를 호출하지 못했어요.",
    ),
    _spec(
        "playground.input_too_large",
        "입력이 너무 커서 대화 기억에 저장하지 못했어요.",
    ),
    _spec(
        "playground.agent_not_invocable",
        "이 에이전트를 호출할 권한이 없어요.",
    ),
    _spec(
        "playground.runtime_not_ready",
        "에이전트가 아직 준비되지 않았어요. 배포가 끝난 뒤 다시 시도해 주세요.",
    ),
    # ── 거버넌스·승인 ───────────────────────────────────────────────────────
    _spec(
        "governance.responsibility_incomplete",
        "담당자 연락처가 비어 승인을 진행할 수 없어요.",
    ),
    _spec(
        "governance.gate_rejected",
        "스캔 게이트가 반려했어요.",
    ),
    _spec(
        "governance.gate_pending",
        "스캔 게이트 결과를 기다리고 있어요.",
    ),
    _spec(
        "governance.rescan_partial_refused",
        "일부만 다시 스캔할 수 없어요. 전체 재스캔을 실행해 주세요.",
    ),
    # ── 커넥터 (아웃바운드 OAuth) ───────────────────────────────────────────
    _spec(
        "connector.validation_failed",
        "커넥터 설정을 확인해 주세요: {reason}",
        params=("reason",),
    ),
    _spec(
        "connector.provider_requires_auth",
        "이 제공자는 인증 없이 도구 목록을 읽을 수 없어 등록 화면에서 받을 수 없어요.",
        note="Notion·Slack 등 무인증 401 인 MCP. 실측 근거는 external-mcp-3lo-provider-facts.",
    ),
    _spec(
        "connector.consent_incomplete",
        "동의가 끝나지 않았어요. 동의 포털에서 마친 뒤 다시 확인해 주세요.",
        note="target 이 PENDING_AUTH·FAILED 인 상태를 「연결됨」으로 렌더하지 말 것.",
    ),
    # ── 사용자·인증 ─────────────────────────────────────────────────────────
    _spec(
        "user.not_found",
        "사용자를 찾을 수 없어요.",
    ),
    _spec(
        "user.already_exists",
        "{email} 은 이미 있는 사용자예요.",
        params=("email",),
    ),
    _spec(
        "user.bulk_upload_invalid",
        "업로드 파일을 읽을 수 없어요: {reason}",
        params=("reason",),
    ),
    _spec(
        "auth.session_expired",
        "세션이 만료됐어요. 다시 로그인해 주세요.",
    ),

    # =======================================================================
    # 2026-09-09 2차 — 라우터 실측에서 요청된 코드
    #
    # 9개 도메인을 훑어 「기존 코드로는 뜻이 어긋난다」고 보고된 자리들이에요. 억지로 기존
    # 코드에 끼우면 영어 화면이 «다른 사실» 을 말하게 되므로 각각 코드를 뒀어요.
    # (예: `catalog.name_taken` 은 「이름을 바꿔라」인데 실제 충돌은 name+version 조합이라
    #  버전을 올리면 같은 이름으로 등록됨 → `catalog.name_version_taken` 을 따로 둠.)
    #
    # `params` 는 «문장에 실제로 박힌 인자» 로 정했어요 — 선언과 문장이 어긋나면 아래
    # `_validate_specs` 가 import 시점에 막아요(1차에서 15건 그렇게 잡혔어요).
    # =======================================================================
    # ── 자산 등록·카탈로그 (추가) ───────────────────────────────────────────────────
    _spec(
        "catalog.agent_card_name_missing",
        "agent 이름을 확인할 수 없어요 (카드 name 없음).",
        note="agent-card.json 에 name 이 없는 경우를 가리키는 코드가 없음. common.unexpected 로 바꾸면 등록자가 고칠 지점(카드의 name 필드)이 사라짐.",
    ),
    _spec(
        "catalog.agent_endpoint_required",
        "Agent 타입은 agent_endpoint가 필요해요.",
        note="위와 같음 — 필수 필드 누락 코드가 레지스트리에 없음.",
    ),
    _spec(
        "catalog.agent_not_found",
        "Agent를 찾을 수 없어요.",
        note="catalog.asset_not_found says \"자산\" and common.not_found says \"요청한 대상\" — both drop the kind, and this screen distinguishes an agent from an MCP asset. 6",
    ),
    _spec(
        "catalog.asset_approval_unobservable",
        "자산의 현재 승인 상태를 관측할 수 없어 인가 원장을 변경하지 않았어요.",
        note="reason=asset_approval_unobservable. Subject is the asset's APPROVED status, not the MCP descriptor, so mcp.descriptor_unobservable would name the wron",
    ),
    _spec(
        "catalog.asset_not_approved",
        "현재 APPROVED 상태가 아닌 자산의 인가 원장은 변경할 수 없어요.",
        note="reason=asset_not_approved. authorization.tool_not_approved is about a tool binding, not the asset record's registry status.",
    ),
    _spec(
        "catalog.asset_type_not_installable",
        "{descriptor_type}은 설치를 지원하지 않아요.",
        params=("descriptor_type",),
        note="catalog.install_target_unsupported 의 주체는 설치 «대상 도구»(Claude Code 등)인데 여기 주체는 «자산 타입»(App 등 _ASSET_TYPE_TO_DESCRIPTOR 에 없는 DescriptorType)임. target 인자에 ",
    ),
    _spec(
        "catalog.asset_type_unsupported",
        "지원하지 않는 타입이에요.",
        note="catalog.model_unsupported 는 모델(LLM) 전용 문장임. 자산 타입 미지원 코드가 없음.",
    ),
    _spec(
        "catalog.asset_version_changed",
        "자산 버전이 변경됐어요. 현재 버전으로 policy를 다시 작성해 주세요.",
        note="Also at :1993. Not common.conflict_stale_read — the remedy is to re-author the policy for the new version, not to reload and retry the same write.",
    ),
    _spec(
        "catalog.mcp_asset_not_found",
        "MCP 자산을 찾을 수 없어요.",
        note="catalog.asset_not_found drops the \"MCP\" qualifier, which is load-bearing on the tool-binding screen (agent vs MCP asset are both assets). Also at :215",
    ),
    _spec(
        "catalog.mcp_deploy_mode_removed",
        "배포형 MCP는 이 엔드포인트로 등록할 수 없어요. 소스 업로드 배포 흐름(POST /api/mcp/deploy/init)을 사용해 주세요.",
        note="제거된 경로(410)를 가리키는 코드가 없음. remediation 은 error_detail(remediation=) 으로 그대로 보존 가능하나 message 쪽 코드가 필요함. 같은 뜻의 두 번째 사이트가 1663(McpDeployModeRemoved 예외 rela",
    ),
    _spec(
        "catalog.mcp_source_finalize_not_allowed",
        "MCP 소스는 배포 입력으로만 확정할 수 있어요.",
        note="위와 같은 이유. 이 경로는 source 버전 롤백까지 수행한 뒤 거절하므로 문장이 「확정」 단계를 가리켜야 함.",
    ),
    _spec(
        "catalog.mcp_source_upload_not_allowed",
        "MCP 소스는 배포 입력으로만 업로드할 수 있어요.",
        note="MCP 소스 업로드 경로 제한을 가리키는 코드가 없음. 1269 의 finalize 쪽 문장과 단계가 달라(업로드 티켓 발급 vs 확정) 한 코드로 합치면 어느 단계에서 막혔는지 사라짐.",
    ),
    _spec(
        "catalog.mcp_uses_dedicated_endpoint",
        "MCP는 /api/mcp/register 로 등록해요 (중앙 호스팅).",
        note="「다른 엔드포인트를 쓰라」는 라우팅 안내라 기존 코드 중 뜻이 같은 것이 없음. common.unexpected 로 바꾸면 처방이 통째로 사라짐.",
    ),
    _spec(
        "catalog.name_version_taken",
        "같은 이름의 {name} {version}이(가) 이미 있어요 — 버전을 올리거나 이름을 바꿔주세요.",
        params=("name", "version"),
        note="catalog.name_taken 은 「그 이름이 이미 쓰였으니 다른 이름을 써라」인데, 실제 충돌은 name+version 조합이고 버전을 올리면 같은 이름으로 등록됨(_duplicate_registration_error 는 RecordAlreadyExists 경로)",
    ),
    _spec(
        "catalog.no_installable_source_version",
        "설치 가능한 소스 버전이 없어요.",
        note="catalog.version_not_found 는 「그 버전이 없다」이고 이 문장은 「sourcePrefix 가 부족해 설치 가능한 버전 자체가 없다」임(요청한 버전 유무와 무관). 404 가 아니라 422 인 이유도 그 차이임.",
    ),
    _spec(
        "catalog.owner_only_mutation",
        "본인이 등록한 자산만 수정·삭제할 수 있어요.",
        note="common.forbidden(「이 작업을 할 권한이 없어요」)로 바꾸면 「본인이 등록한 자산만」이라는 조건이 사라짐. 이 화면에서 그 조건이 유일한 안내(관리자여도 남의 자산은 못 고침)이라 조건 손실이 실질적임.",
    ),
    _spec(
        "catalog.purge_partial_failure",
        "자산 레코드는 삭제했지만 일부 관련 데이터 정리에 실패했어요. 결과를 확인해 주세요.",
        note="위와 같음. 933 과 결과가 반대(레코드 보존 vs 삭제됨)라 한 코드로 합칠 수 없음. 역시 200 본문이라 봉투 결정이 선행 조건임.",
    ),
    _spec(
        "catalog.purge_registry_preserved",
        "일부 정리를 완료하지 못해 자산 레코드를 보존했어요. 결과를 확인한 뒤 다시 시도해 주세요.",
        note="삭제 부분 실패 코드가 없음. ⚠️ 이 문장은 HTTPException detail 이 아니라 200 응답 본문의 `message` 필드라, 코드를 추가하기 전에 성공/부분성공 본문에도 같은 {code, params, message} 봉투를 쓸지 결정이 필요함(이번 작",
    ),
    _spec(
        "catalog.responsibility_admin_only",
        "책임자 변경과 감사 이력 조회는 admin 전용이에요.",
        note="common.forbidden 은 「왜」를 잃음 — 여기서는 admin 전용이라는 사실이 안내의 전부임. 459 와 같은 403 이지만 사유가 달라 한 코드로 합칠 수 없음.",
    ),
    _spec(
        "catalog.skill_markdown_required",
        "Skill 타입은 skill_markdown이 필요해요.",
        note="common.field_required 는 「수정할 필드를 하나 이상 지정해야 해요」로 PATCH 용 문장임. 특정 필드 누락을 가리키는 코드가 없음.",
    ),
    _spec(
        "catalog.source_file_not_text",
        "binary file — 텍스트로 읽을 수 없어요.",
        note="415 바이너리 파일 사유 코드가 없음. common.unexpected 로 바꾸면 「텍스트가 아니다」라는 유일한 정보가 사라짐.",
    ),
    # ── MCP (추가) ──────────────────────────────────────────────────────────
    _spec(
        "mcp.asset_not_approved_for_tools",
        "승인된 MCP 자산만 tool을 연결할 수 있어요.",
        note="Same claim as :3817 from the request path; would reuse catalog.asset_not_approved if the sentence is worded neutrally (\"자산이 승인되지 않아 …\").",
    ),
    _spec(
        "mcp.asset_version_mismatch",
        "MCP 버전이 달라요. 현재 승인 버전으로 다시 요청해 주세요.",
        note="mcp.descriptor_version_mismatch reads \"…승인할 수 없어요\" — this is the request path, not the approve path, so that code would claim an approval was refused ",
    ),
    _spec(
        "mcp.gateway_target_failed_registration_not_reclaimed",
        "MCP 를 Gateway 에 연결하지 못했어요. 등록 레코드를 회수하지 못해 관리자 정리가 필요해요 (M2 OAuth Gateway target provisioning failed).",
        note="1761 과 한 코드로 합치면 「되돌렸다」를 회수 실패 상태에서도 말하게 됨(AGENTS.md 의 미관측·미회수를 성공으로 표시 금지). 보존 필요 필드: reason·record_reclaimed·record_id·gateway_target_leaked·remedia",
    ),
    _spec(
        "mcp.gateway_target_failed_registration_reclaimed",
        "MCP 를 Gateway 에 연결하지 못해 등록을 되돌렸어요 (M2 OAuth Gateway target provisioning failed).",
        note="회수 성공/실패 두 문장이 짝(1761·1774)이고, 「되돌렸다」와 「되돌리지 못해 관리자 정리 필요」는 사용자 행동이 반대임. 기존 mcp.* 코드에는 Gateway target provisioning 실패가 없음. 보존 필요 필드: reason·record_rec",
    ),
    _spec(
        "mcp.gateway_target_missing",
        "gateway target이 아직 없어요. MCP를 먼저 연결해 주세요.",
        note="Absence, not unobservability — and it carries a remediation (connect the MCP first) that no existing code has.",
    ),
    _spec(
        "mcp.gateway_target_unobservable",
        "MCP Gateway Target 원장을 확인할 수 없어 operation 권한을 줄 수 없어요.",
        note="Unobservable Gateway Target ledger. Distinct from mcp.descriptor_unobservable (the descriptor is readable; the Target index is not).",
    ),
    _spec(
        "mcp.no_tools_exposed",
        "tool을 하나도 제공하지 않는 MCP는 등록할 수 없어요.",
        note="mcp.endpoint_unreachable 은 연결 실패이고 여기는 핸드셰이크가 «성공»했는데 tool 이 0개인 경우임. 도달 실패로 렌더하면 원인을 잘못 안내함.",
    ),
    _spec(
        "mcp.operation_drifted",
        "상류 목록에서 사라졌거나 재등장 확인 중인 MCP operation에는 새 권한을 줄 수 없어요.",
        note="MISSING/RETIRED/reappeared drift states. No drift code exists in the registry.",
    ),
    _spec(
        "mcp.operation_not_found",
        "이 MCP에 없는 operation이에요.",
        note="mcp.tool_not_in_ledger (\"원장에 없는 도구 이름이에요: {tool}\") is about the drift ledger, not the descriptor's operation list, and it requires a {tool} param this",
    ),
    _spec(
        "mcp.sensitivity_change_in_flight",
        "이 도구에 진행 중인 변경이 있거나 상태가 달라졌어요.",
        note="common.conflict_stale_read 는 「다시 읽고 시도하면 됨」 인데 이 문장은 「진행 중인 변경이 있을 수 있음」 이라는 추가 조건을 담음 — 재조회로 풀리지 않는 경우를 포함하므로 좁은 주장이 넓어짐. 이 detail 도 code 슬롯에 도메인 슬러그",
    ),
    _spec(
        "mcp.sensitivity_change_not_found",
        "민감도 변경 요청을 찾지 못했어요.",
        note="common.not_found 는 「요청한 대상을 찾을 수 없어요」 로 어느 대상인지가 사라짐 — 이 화면에는 자산·도구·변경요청 세 대상이 함께 있어 구분이 필요함. 게다가 이 detail 은 이미 code:\"sensitivity_change_not_found\" 슬러",
    ),
    _spec(
        "mcp.sensitivity_changed",
        "MCP operation의 민감도 태그가 신청 후 변경됐어요.",
        note="reason=mcp_sensitivity_changed. Same as above — sensitivity retirement is in flight. common.conflict_stale_read would be wrong: the user cannot fix th",
    ),
    _spec(
        "mcp.sensitivity_missing",
        "MCP operation의 민감도 태그가 없어 승인할 수 없어요.",
        note="reason=mcp_sensitivity_missing. No sensitivity code exists, and per your instruction that absence is on purpose (ADR-0099 decision 5). Reported, not c",
    ),
    _spec(
        "mcp.sensitivity_unobservable",
        "MCP 민감도 태그를 확인할 수 없어 승인할 수 없어요.",
        note="reason=mcp_sensitivity_unobservable. mcp.descriptor_unobservable is a different subject (the descriptor was read; the sensitivity tag inside it could ",
    ),
    _spec(
        "mcp.sensitivity_unobservable_at_request",
        "MCP 민감도 태그를 확인할 수 없어 operation 권한을 줄 수 없어요.",
        note="Same cause as :633 but the request path, not the approval path — the sentence says \"배선할 수 없어요\", not \"승인할 수 없어요\". Sensitivity retirement caveat applies",
    ),
    _spec(
        "mcp.target_collision_unobservable",
        "Gateway Target 이름 충돌을 확인할 수 없어요.",
        note="「관측 실패」계열이지만 mcp.descriptor_unobservable 은 descriptor 관측 실패라 대상이 다름. 이 문장은 registry list_records 실패로 충돌 «검사 자체»를 못 한 상태라, descriptor 코드로 바꾸면 부재/관측실패 구",
    ),
    # ── 도구 인가 (추가) ────────────────────────────────────────────────────────
    _spec(
        "authorization.agent_owner_only",
        "본인이 등록한 Agent만 수정할 수 있어요.",
        note="common.forbidden (\"이 작업을 할 권한이 없어요\" / \"You don't have permission to do this.\") is status-correct but drops the reason — the caller is not the registra",
    ),
    _spec(
        "authorization.asset_not_declared",
        "이 Agent의 의존성(agoraDependencies.mcpAssets)에 없는 MCP 자산이에요.",
        note="Declaration-scope refusal; no code covers \"the agent never declared this asset\".",
    ),
    _spec(
        "authorization.binding_desired_state_conflict",
        "기존 권한 신청 상태와 달라 덮어쓸 수 없어요.",
        note="Returned inside errors[].detail of the batch propose path. common.conflict_stale_read is wrong — reloading does not help, the batch refuses to flip an",
    ),
    _spec(
        "authorization.binding_revoked",
        "회수된 신청이에요. Agent × Tool 화면에서 다시 허용해 주세요. / 반려된 신청이에요. 다시 신청해야 해요. / 같은 Gateway 도구 이름을 가리키는 승인 행이 둘 이상이에요. 강제 지점은 이 경우 양쪽 다 거부해요 — 옛 버전 binding 을 먼저 회수해 주세요. / 이 신청은 지금 상태로는 처리할 수 없어요.",
        note="Four sentences selected by layer.reason (binding_revoked / binding_rejected / duplicate_gateway_action / default). Needs four codes — authorization.bi",
    ),
    _spec(
        "authorization.elevation_justification_required",
        "ReadWrite·FullAccess 상향은 사유(justification)가 필요해요.",
        note="authorization.request_justification_required is the per-tool request justification; this is the permission-group elevation justification on a differen",
    ),
    _spec(
        "authorization.expiry_must_be_future",
        "만료 시각은 현재보다 이후여야 해요.",
        note="No validation code for a past expiry. Also at :5042.",
    ),
    _spec(
        "authorization.grant_not_found",
        "AccessGrant를 찾을 수 없어요.",
        note="Legacy grant-id route. common.not_found drops the subject.",
    ),
    _spec(
        "authorization.grant_not_found_for_subject",
        "그 주체에게 부여된 권한이 없어요.",
        note="Live ⑦ tool-grant revoke path. common.not_found drops the subject, and authorization.human_grant_missing is the interceptor's runtime denial (\"호출한 사람에",
    ),
    _spec(
        "authorization.grant_subject_exclusive",
        "권한 주체는 사용자 또는 그룹 하나여야 해요(둘 다이거나 둘 다 비어 있으면 안 돼요).",
        note="No code expresses the exclusive-or input rule. common.field_required (\"수정할 필드를 하나 이상 지정해야 해요\") is the opposite claim — it asks for at least one, this ",
    ),
    _spec(
        "authorization.label_grant_removed",
        "capability 라벨 단위 권한 부여는 없어졌어요. 도구별 부여 화면을 써 주세요.",
        note="410 gone-route notice shared by :1793 and :1806 via the _LABEL_GRANT_GONE constant. reason=label_grant_removed. A deprecation notice is exactly the ki",
    ),
    _spec(
        "authorization.operation_not_declared",
        "이 Agent가 선언하지 않은 MCP version 또는 operation이에요.",
        note="Sibling of the above at version/operation granularity.",
    ),
    _spec(
        "authorization.permission_group_unknown",
        "알 수 없는 권한 그룹이에요.",
        note="PermissionGroup enum parse failure. Note this route writes the deprecated per-agent layer (ADR-0112), so a code here may not be worth minting.",
    ),
    _spec(
        "authorization.principal_unverifiable",
        "이 사용자를 디렉토리에서 확인할 수 없어 권한을 부여하지 않았어요.",
        note="reason=principal_unverifiable. user.not_found (\"사용자를 찾을 수 없어요\") loses the fail-closed half (\"권한을 부여하지 않았어요\") and asserts absence where this is a Cogni",
    ),
    _spec(
        "authorization.request_already_handled",
        "이미 처리된 요청이에요(REQUESTED 아님).",
        note="Not a stale read — the request reached a terminal state, so reloading and retrying is not the remedy. Also at :3006.",
    ),
    _spec("authorization.requester_unresolved", "저장된 신청자를 디렉토리에서 확인할 수 없어 승인하지 않았어요."),
    _spec(
        "authorization.shared_policy_provisioning_failed",
        "원장 변경은 저장됐지만 공유 Gateway 정책을 그 상태에 맞추지 못했어요. / 원장 변경은 저장됐고 공유 Gateway 정책은 활성화 중이에요.",
        note="⚠️ authorization.shared_policy_write_blocked is the WRONG code here and I deliberately did not use it. Its EN text is \"Approval stopped — the Gateway ",
    ),
    _spec(
        "authorization.subject_kind_invalid",
        "subject_kind 는 group 또는 principal 이어야 해요.",
        note="Enum validation on a path parameter; no matching code.",
    ),
    _spec(
        "authorization.tool_binding_not_found",
        "tool binding을 찾을 수 없어요.",
        note="common.not_found drops the subject. 3 sites: :2864, :3006, :3831.",
    ),
    # ── 도메인 규칙 (추가) ───────────────────────────────────────────────────────
    _spec(
        "domain_rule.asset_target_ledger_invalid_warning",
        "{name}: Gateway Target 원장이 유효하지 않아요.",
        params=("name",),
        note="options 200 본문의 warnings[]. 대응 코드 없음. 자산 이름이 문장에 박혀 있어 코드로 옮길 때 params 로 빼야 함.",
    ),
    _spec(
        "domain_rule.asset_target_ledger_legacy",
        "민감도별 Gateway Target 원장이 없는 자산이에요(legacy). Cedar action 이름을 확정할 수 없어 도메인 규칙을 걸 수 없어요.",
        note="options 200 본문의 AssetOption.reason. 「왜 이 자산은 고를 수 없나」를 말하는 문장인데 대응 코드 없음.",
    ),
    _spec(
        "domain_rule.asset_target_ledger_unreadable",
        "Gateway Target 원장을 읽지 못했어요: {exc}",
        params=("exc",),
        note="options 200 본문의 AssetOption.reason. 대응 코드 없고, 200 본문 필드라 코드를 실을 자리가 계약에 없음(설계 단계).",
    ),
    _spec(
        "domain_rule.asset_tools_unreadable",
        "자산 원장의 도구 목록을 읽지 못했어요: {tools_reason}",
        params=("tools_reason",),
        note="options 200 본문. mcp.upstream_endpoint_unknown 은 업스트림 endpoint 미상이라는 다른 원인이고, 여기 reason 은 descriptor_tools_empty 같은 원장 파싱 슬러그임.",
    ),
    _spec(
        "domain_rule.asset_tools_unreadable_warning",
        "{name}: 도구 목록을 읽지 못했어요({tools_reason}). 인자 이름을 확인할 수 없으니 자유 입력의 오타 위험이 커요.",
        params=("name", "tools_reason"),
        note="options 200 본문의 warnings[]. 「오타 위험」이라는 처방이 이 문장의 핵심이고 어느 코드에도 없음.",
    ),
    _spec(
        "domain_rule.conflict_action_listed",
        "같은 도구를 이름으로 허용하는 permit 이 살아 있어요",
        note="_CONFLICT_LABELS 네 항목 중 action_unrestricted 만 코드가 있음(domain_rule.action_unrestricted). 나머지 세 개에 그 코드를 쓰면 「모든 도구가 이미 허용됨」이라는 훨씬 넓은 거짓 주장이 됨. 이 label 은 ",
    ),
    _spec(
        "domain_rule.conflict_duplicate_rule",
        "같은 도구에 도메인 규칙이 이미 있어요 — permit 은 합집합이라 느슨한 쪽이 이겨요",
        note="위와 동일. 「이미 있는 도메인 규칙과 중복」은 굵은 문 충돌과 다른 사건임.",
    ),
    _spec(
        "domain_rule.conflict_target_listed",
        "이 도구가 속한 Gateway Target 을 허용하는 permit 이 살아 있어요 — Target 단위 permit 은 그 안의 도구를 함께 열어요",
        note="위와 동일. Target 단위 permit 이라는 사실이 이 문장의 내용이고 어느 기존 코드에도 없음.",
    ),
    _spec(
        "domain_rule.conflict_unobservable",
        "라이브 Cedar 정책을 읽지 못해 굵은 문 충돌을 판정할 수 없었어요. 관측하지 못한 것을 「충돌 없음」으로 적지 않으려고 저장을 멈췄어요.",
        note="mcp.descriptor_unobservable 이 같은 「관측 실패」 계열이지만 대상이 MCP descriptor 임. Cedar 라이브 정책 관측 실패에 그걸 쓰면 화면이 엉뚱한 자원을 가리킴. reason 슬러그 conflict_unobservable 는 유지 ",
    ),
    _spec(
        "domain_rule.conflict_unobservable_on_promote",
        "라이브 Cedar 정책을 읽지 못해 굵은 문 충돌을 다시 판정할 수 없었어요. 관측하지 못한 상태로 강제를 켜지 않아요.",
        note="생성 경로(:214)는 「저장을 멈췄어요」, 승격 경로는 「강제를 켜지 않아요」 — 무엇이 일어나지 않았는지가 다름. 하나로 합치면 승격 실패를 저장 실패로 읽게 됨.",
    ),
    _spec(
        "domain_rule.create_failed",
        "정책을 만들지 못했어요: {type}: {exc}",
        params=("type", "exc"),
        note="bare str(e) 가 아니라 사전 정의 접두어 + 예외 텍스트임. 대응 코드 없음. common.unexpected 는 「원인 특정 못함」이라 이 자리(원격 create_policy 실패)보다 넓음.",
    ),
    _spec(
        "domain_rule.ineffective_coarse_permit",
        "이 도구는 다른 ACTIVE permit 이 이미 허용하고 있어요. Cedar 의 permit 은 합집합이라 이 정책을 추가해도 요청이 거부되지 않아요.",
        note="domain_rule.action_unrestricted 는 「action 을 제한하지 않는 permit 이 살아 있어 이 Gateway 의 모든 도구가 이미 허용돼요」 — 네 충돌 종류 중 action_unrestricted 하나에만 참인 좁은 주장임. 이 409 는",
    ),
    _spec(
        "domain_rule.ineffective_on_promote",
        "승격 시점에도 다른 ACTIVE permit 이 이 도구를 허용하고 있어요. 강제로 올려도 요청이 거부되지 않아요.",
        note="생성 시점(:191)과 다른 문장임 — 「승격 시점에도 다시 재봤다」와 「강제로 올려도 소용없다」가 이 문장의 내용이고, 생성용 코드로 뭉치면 승격 화면에서 판정을 다시 했다는 사실이 사라짐. action_unrestricted 는 :191 과 같은 이유로 부적합.",
    ),
    _spec(
        "domain_rule.options_unreadable",
        "선택지를 읽지 못했어요: {type}: {exc}",
        params=("type", "exc"),
        note="「폼 선택지(자산→도구→인자)를 읽지 못함」에 해당하는 코드가 없음. common.unexpected 로 접으면 관리자가 무엇을 다시 시도해야 하는지 사라짐(웹도 같은 문장을 하드코딩해 둠 — DomainPolicyClient.tsx:837).",
    ),
    _spec(
        "domain_rule.promote_failed",
        "승격하지 못했어요: {type}: {exc}",
        params=("type", "exc"),
        note="위와 같은 형태의 승격 경로 버전. 생성 실패와 같은 코드로 뭉치면 어느 동작이 실패했는지가 사라짐.",
    ),
    _spec(
        "domain_rule.promotion_raw_state_unobservable",
        "라이브 정책을 읽지 못해 승격하지 않았어요: {type}: {exc}",
        params=("type", "exc"),
        note="EnforcementPromotionRefused 문장이 라우터 :283 에서 message=str(exc) 로 나감. 승격 전 라이브 문장 관측 실패에 해당하는 코드가 없음. exc.reason 슬러그(raw_state_unobservable)는 유지 대상.",
    ),
    _spec(
        "domain_rule.promotion_statement_drifted",
        "라이브 Cedar 문장이 원장과 달라요. 누군가 정책을 직접 고쳤을 수 있어요 — 무엇이 강제될지 확정할 수 없어서 승격하지 않았어요.",
        note="같은 라우터 자리(:283)에서 나가는 두 번째 문장. 드리프트는 관측 실패와 다른 사건(본 값이 «다르다»)이라 위 코드와 합칠 수 없음. exc.reason 슬러그(statement_drifted)는 유지 대상이고 테스트가 그것을 단정함(test_domain_pol",
    ),
    _spec(
        "domain_rule.remote_delete_failed",
        "원격 정책을 지우지 못해 원장을 남겨 뒀어요: {type}: {exc}",
        params=("type", "exc"),
        note="delete 는 200 + {\"deleted\": false, \"reason\": …} 로 답하고 화면이 그 reason 을 그대로 그림(200 본문이라 error_detail 이 안 맞음). 「원장을 남겨 뒀다」가 재시도 좌표를 보존했다는 뜻이라 일반 실패 코드로 접을 ",
    ),
    _spec(
        "domain_rule.shared_policy_activating",
        "도메인 규칙 변경은 저장됐고 공유 Gateway 정책은 활성화 중이에요.",
        note="authorization.shared_policy_write_blocked 는 「승인을 멈췄어요」 — 작업이 안 일어났다는 주장임. 여기는 원장 변경이 «커밋된» 뒤의 부분 실패라(detail 에 ledger_committed=True) 그 코드를 쓰면 관리자가 규칙이",
    ),
    _spec(
        "domain_rule.shared_policy_out_of_sync",
        "도메인 규칙 변경은 저장됐지만 공유 Gateway 정책을 그 상태에 맞추지 못했어요.",
        note="위와 같은 이유. 그리고 「활성화 중(재시도하면 됨)」과 「맞추지 못함(관리자 개입 필요)」은 처방이 달라 한 코드로 뭉칠 수 없음. reason 슬러그 shared_policy_provisioning_failed 는 유지 대상.",
    ),
    # ── 배포 (추가) ───────────────────────────────────────────────────────────
    _spec(
        "deploy.authorization_status_unknown",
        "Agent authorization 상태를 확인할 수 없어요.",
        note="No matching code. Appears twice (:742 provisioning fail-closed, :813 verifying fail-closed fallback). `authorization.shared_policy_write_blocked` is a",
    ),
    _spec(
        "deploy.build_artifact_tools_invalid",
        "빌드 산출물의 tools 형식이 올바르지 않아요.",
        note="No matching code. Raised as `ValueError` and relayed at :501 via `_fail(..., str(e), ...)` — same exception-hop problem as agent_jobs.py:548. Its sibl",
    ),
    _spec(
        "deploy.builtin_reachability_unknown",
        "내장 도구 도달성을 확인할 수 없어요.",
        note="No matching code. `deploy.verify_tools_failed` claims a failure; this is an unobserved axis promoted to a block by the `fail_closed_on_unknown_builtin",
    ),
    _spec(
        "deploy.builtin_undeclared_resource_retained",
        "선언되지 않은 내장 도구 리소스가 배포 원장에 남아 있어요.",
        note="No matching code. This is `BuiltinObservabilityReport.reason` — a SECOND string-only report type with no code field, copied into `VerifyReport.reason`",
    ),
    _spec(
        "deploy.cedar_policy_failed_no_findings",
        "Cedar policy 배포에 실패했어요. (원인이 기록되지 않았어요)",
        note="No matching code. The parenthetical is load-bearing: IH-68 added it precisely because 'failed' with no cause is undiagnosable. A code that drops it wo",
    ),
    _spec(
        "deploy.cedar_policy_not_ready",
        "Cedar policy가 준비되지 않았어요(상태={status})",
        params=("status",),
        note="No matching code. Template is predefined; `{status}` is an observed AWS policy status, so it belongs in `params`, not baked into the sentence.",
    ),
    _spec(
        "deploy.memory_id_mismatch",
        "기존 AgentCore Memory ID가 배포 대상과 일치하지 않아요.",
        note="No matching code. ⚠️ Shape problem: this is a `RuntimeError` raised inside the BUILDING try-block, caught at :600 and re-wrapped as 'AgentCore Runtime",
    ),
    _spec(
        "deploy.name_blocked_by_dead_asset",
        "「{name}」은 반려·폐기된 동명 자산이 남아 있어 쓸 수 없어요. 관리자에게 정리를 요청하거나 다른 이름을 써주세요.",
        params=("name",),
        note="「반려·폐기 레코드가 이름을 점유하고 있고, 사용자가 스스로 풀 수 없어 관리자 정리를 요청해야 함」이라는 처방을 담은 코드가 없음. catalog.name_taken·deploy.runtime_name_taken 둘 다 「다른 이름을 써라」로 끝나서 관리자 정리 경로",
    ),
    _spec(
        "deploy.name_taken_by_asset",
        "「{name}」은 이미 사용 중인 이름이에요. 다른 이름으로 바꿔 주세요.",
        params=("name",),
        note="가장 가까운 것은 catalog.name_taken(\"「{name}」 은 이미 있는 자산 이름이에요\")이고 뜻은 거의 같음. 그래도 빌려 쓰지 않은 이유 둘 — ⑴ 그 문장은 등록 경로의 문장이고 catalog 도메인 소유라, 거기서 문구를 손보면 배포 화면 문장이 조",
    ),
    _spec(
        "deploy.name_unusable",
        "「{name}」은 사용할 수 없는 이름이에요. 다른 이름으로 바꿔 주세요.",
        params=("name",),
        note="모르는 사유로 degrade 하는 자리임. deploy.name_invalid(\"「{name}」 에는 쓸 수 없는 문자가 있어요\")는 «문자» 문제라는 더 좁은 주장을 해서, 이름 충돌인데 문자 탓으로 읽히는 잘못된 문장이 됨. common.unexpected 는 「요",
    ),
    _spec(
        "deploy.redeploy_asset_type_mismatch",
        "MCP 자산만 이 경로로 재배포할 수 있어요.",
        note="「이 재배포 경로는 MCP 자산만 받는다」는 자산 타입 불일치 코드가 레지스트리에 없음. catalog.asset_not_found 는 없다는 주장(자산은 있고 타입이 다름), common.unexpected 는 원인을 지움",
    ),
    _spec(
        "deploy.redeploy_runtime_missing",
        "배포된 agent가 아니라 재배포할 수 없어요.",
        note="「이 레코드에는 갱신할 Runtime 이 없다」는 코드가 없음. playground.runtime_not_ready 는 「배포가 끝나면 된다」고 기다림을 시사하지만 이 경우는 애초에 배포된 runtime 이 없는 상태라 더 기다려도 안 됨 — 뜻이 다름",
    ),
    _spec(
        "deploy.redeploy_topology_refused",
        "기존 Gateway Target topology 관측 증거가 없어 재배포를 거부해요. 단계 ③ 승인 흐름이 필요해요.",
        note="No matching code. `_redeploy_topology_error()` produces SEVEN variants of 'refuse the redeploy, stage-3 approval needed' (:236, :242, :247, :252/:260/",
    ),
    _spec(
        "deploy.sensitivity_gate_unwired",
        "재배포 민감도 승인 게이트가 준비되지 않았어요.",
        note="No matching code. This is one of FOUR sensitivity-gate sentences (:515 unwired, :533 malformed response, :541 awaiting movement/approval, :556 sanitiz",
    ),
    _spec(
        "deploy.sensitivity_move_applied_lambda_failed",
        "민감도 Target 이동은 적용됐지만 Lambda 코드 갱신은 실패했어요.",
        note="No matching code. This is a PARTIAL-APPLY disclosure (the move landed, the code update did not) written into `job.error['sensitivity_consistency']['re",
    ),
    _spec(
        "deploy.target_name_collision_uncheckable",
        "Gateway Target 이름 충돌을 확인할 수 없어요.",
        note="Registry 조회가 실패해 «관측 불가» 인 상태(미관측 ≠ 부재). common.unexpected 로 접으면 어떤 검사를 못 돌렸는지가 사라져서, 사용자는 재시도가 의미 있는 실패인지 알 수 없음. ⚠️ 같은 문장이 api/src/agora/domains/cat",
    ),
    _spec(
        "deploy.verify_builtin_probe_skipped",
        "선언된 내장 도구의 이름은 관측했지만 도달성 probe는 실행하지 않았어요.",
        note="No matching code. This rides an `ok=True, verdict='unknown'` report — a SUCCESS with an unobserved axis. Any code chosen must not read as a failure, a",
    ),
    _spec(
        "deploy.verify_conversation_manager_unobservable",
        "배포 Runtime의 conversation manager 설정을 관측할 수 없어요.",
        note="No matching code. Paired with :920 ('배포 Runtime의 conversation manager가 원장 선언과 달라요.') which needs its own diverged code — unobservable and diverged mus",
    ),
    _spec(
        "deploy.verify_declared_tools_missing",
        "선언된 도구가 없어요: {tools}",
        params=("tools",),
        note="No matching code. Deliberately the counterpart of :1086 (partial loss = declaration problem, total loss = authorization). ⚠️ This is one of two `parts",
    ),
    _spec(
        "deploy.verify_memory_unobservable",
        "DISABLED Memory runtime 상태를 관측할 수 없어요.",
        note="No memory codes exist. There are NINE distinct memory sentences in this file (:940, :955, :965, :980, :995, :1007, :1019, :1039, :1051) split across t",
    ),
    _spec(
        "deploy.verify_negative_control_absent_blocked",
        "인가 negative control 후보가 없고 AGORA_DEPLOY_REQUIRE_NEGATIVE_CONTROL=1 이라 배포를 막아요.",
        note="No matching code. The sentence names the explicit policy switch that caused the block, which per AGENTS.md is the required disclosure — a generic code",
    ),
    _spec(
        "deploy.verify_negative_control_allowed",
        "negative control이 미승인 Gateway operation 호출을 허용했어요.",
        note="No matching code. This is the strongest finding the verifier can produce — authorization did NOT hold. It must not share a code with any 'unknown' or ",
    ),
    _spec(
        "deploy.verify_no_read_operation",
        "READ operation이 없어 도구 도달성을 안전하게 관측할 수 없어요. 배포하려면 부작용 없는 READ qualification operation 계약이 필요해요.",
        note="No matching code. ⚠️ This reason has a CONDITIONAL SUFFIX appended in-place (:1183-1190): ' (선언된 READ operation 이 있지만 전부 ④ 승인 대기·미신청이에요 — ReadOnly bas",
    ),
    _spec(
        "deploy.verify_no_tools_received",
        "runtime 이 도구를 하나도 받지 못했어요 — Gateway 인가가 `initialize` 에서 막혔을 수 있어요. interceptor 로그를 보세요 (기대: {tools})",
        params=("tools",),
        note="No matching code, and `deploy.verify_tools_failed` would be actively wrong here: the code comment at :1080-1084 records that in 2026-08-29 reading thi",
    ),
    _spec(
        "deploy.verify_policy_revision_unknown_blocked",
        "Cedar policy revision 을 확인할 수 없고 AGORA_DEPLOY_REQUIRE_NEGATIVE_CONTROL=1 이라 배포를 막아요.",
        note="No matching code. Same switch, different trigger (revision unreadable vs no candidate). Two codes, not one.",
    ),
    _spec(
        "deploy.verify_probe_method_unsupported",
        "옛 scaffold 산출물이라 agora/tool-call probe method를 지원하지 않아요. ADR-0036의 단일 scaffold 생성 경로로 agent를 재생성한 뒤 다시 배포해 주세요.",
        note="No matching code. Note the second sentence is a REMEDIATION ('regenerate the agent, then redeploy') — it belongs in `remediation=`, not folded into th",
    ),
    _spec(
        "deploy.verify_probe_sensitivity_conflict",
        "Registry의 명시 sensitivity와 생성 산출물의 probe 허용 태그가 상충해 호출하지 않았어요({tool}). agent를 재생성해 주세요.",
        params=("tool",),
        note="No matching code. Carries a remediation too. `{tool}` is a platform-derived Gateway tool name, so it is safe as a param.",
    ),
    _spec(
        "deploy.verify_sdk_version_unobservable",
        "배포 Runtime에 설치된 bedrock-agentcore 버전을 관측할 수 없어요.",
        note="No matching code. Its sibling at :846 ('배포 Runtime의 bedrock-agentcore가 검증된 버전과 달라요: actual=…, qualified=…') is the diverged counterpart and needs a se",
    ),
    _spec(
        "deploy.verify_smoke_empty_reply",
        "스모크 테스트 실패: agent가 빈 응답을 줬어요.",
        note="No code covers 'the agent answered, but with nothing'. `deploy.verify_tools_failed` is about tool behavior, not an empty smoke reply.",
    ),
    _spec(
        "deploy.verify_timeout_negative_control",
        "배포 verifier 전체 deadline을 초과해 negative control을 관측할 수 없어요.",
        note="Distinct observation: the negative control (the proof that authorization has teeth) was not run. Folding this into `deploy.verify_timeout` would make ",
    ),
    _spec(
        "deploy.verify_timeout_reachability",
        "배포 verifier 전체 deadline을 초과해 도달성을 관측할 수 없어요.",
        note="`deploy.verify_timeout` ('검증 시간이 지나 결과를 관측하지 못했어요.') is close but strictly broader — it drops WHICH observation was lost. This file has FOUR distinct ",
    ),
    _spec(
        "deploy.verify_timeout_read_probe",
        "배포 verifier 전체 deadline을 초과해 READ 도달성을 관측할 수 없어요.",
        note="Same family as :1492 but a different observation (one READ tool probe, not the whole verify). `deploy.verify_timeout` would erase the distinction.",
    ),
    _spec(
        "deploy.verify_timeout_smoke",
        "배포 verifier 전체 deadline을 초과해 스모크 테스트를 실행할 수 없어요.",
        note="Fourth distinct deadline observation. Also note this one is a plain `str` return from `_smoke()`, not a `VerifyReport` — it is later assigned to `reas",
    ),
    _spec(
        "deploy.verify_tools_pending_approval",
        "도구 {count}개가 관리자 승인 대기 중이에요.",
        params=("count",),
        note="No matching code. `authorization.tool_pending_approval` is singular and is the interceptor's per-call denial — a different subject (one call being den",
    ),
    _spec(
        "deploy.verify_undeclared_tools_exposed",
        "선언되지 않은 도구가 노출됐어요: {tools}",
        params=("tools",),
        note="No matching code. Also joined into `parts` at :1101.",
    ),
    _spec(
        "deploy.waiting_for_resource",
        "{label} 대기 중 ({seen}/{cap} 관측)",
        params=("label", "seen", "cap"),
        note="No matching code, and this is not an error at all — it is `wait_detail()`, a PROGRESS string on the '나의 요청' screen (IH-77). `{label}` is itself one of",
    ),
    # ── Playground 호출 (추가) ────────────────────────────────────────────────
    _spec(
        "playground.agent_not_approved",
        "승인된 Agent만 호출할 수 있어요.",
        note="playground.runtime_not_ready is about deployment progress; this is the registry approval state. Two different remediations.",
    ),
    _spec(
        "playground.agent_not_deployed",
        "배포된 Agent만 호출할 수 있어요.",
        note="playground.runtime_not_ready (\"에이전트가 아직 준비되지 않았어요. 배포가 끝난 뒤 다시 시도해 주세요\") is close but assumes a deploy is in flight; here there is no runtimeArn at al",
    ),
    _spec(
        "playground.asset_not_agent",
        "Agent 자산만 호출할 수 있어요.",
        note="playground.agent_not_invocable(「이 에이전트를 호출할 권한이 없어요」)은 «권한» 문장이에요. 여기는 권한이 아니라 자산 종류(MCP·skill 을 골랐음)라, 그 코드를 쓰면 권한을 달라고 요청하러 가게 만들어요. 1199행(조회 경로, 「A",
    ),
    _spec(
        "playground.asset_not_agent_readable",
        "Agent 자산만 조회할 수 있어요.",
        note="1037행과 같은 사건인데 동사만 달라요(호출/조회). 코드 하나로 덮으려면 동사 없는 문장으로 등록해야 해요 — 현재 레지스트리에는 어느 쪽도 없어요.",
    ),
    _spec(
        "playground.dev_download_all_operations_excluded",
        "고른 operation이 전부 로컬 다운로드 대상이 아니에요: {operations}. 로컬 실행에는 조회(READ) 도구만 담을 수 있어요 — 조회 도구를 하나 이상 골라 주세요.",
        params=("operations",),
        note="레지스트리에 대응 코드가 없어요. ⚠️ 이 detail 도 code=\"DEV_IDENTITY_NO_ACCESS\" 를 이미 싣고 있고 api/tests/test_playground_router.py:719 와 웹 download.test.ts 가 그 값으로 분기해요. 또",
    ),
    _spec(
        "playground.dev_download_config_unavailable",
        "dev 크리덴셜 포함 다운로드에는 AGORA_WEB_BASE_URL 설정이 필요해요.",
        note="설정 누락(서버 구성 결함) 코드가 레지스트리에 없어요. ⚠️ 이 detail 은 이미 code=\"DEV_IDENTITY_CONFIGURATION_UNAVAILABLE\" 를 싣고 있고 api/tests/test_playground_router.py:1205 가 그 값으",
    ),
    _spec(
        "playground.dev_download_issuance_unavailable",
        "dev 크리덴셜 발급 인프라를 사용할 수 없어요. 잠시 후 다시 시도하거나 크리덴셜 없이 코드만 다운로드해 주세요.",
        note="common.unexpected(「요청을 처리하지 못했어요」)로 접으면 「크리덴셜 없이 코드만 받으면 된다」는 복구 경로가 사라져요. detail 이 code=\"DEV_IDENTITY_ISSUANCE_UNAVAILABLE\" 를 이미 싣고 웹 download.test.t",
    ),
    _spec(
        "playground.dev_download_no_authorized_operation",
        "선택한 MCP tool에 다운로드 가능한 operation이 없어요: {tools}. 거버넌스에서 자산 권한 정책과 사용자 grant를 확인하거나 해당 tool을 제외해 주세요.",
        params=("tools",),
        note="837행과 달리 「애초에 통과가 없던」 경우로, 처방이 거버넌스 확인이에요. detail 이 action_url=\"/governance\" 와 code=\"DEV_IDENTITY_NO_ACCESS\" 를 이미 싣고 있어요(같은 키 충돌).",
    ),
    _spec(
        "playground.dev_download_target_unresolved",
        "Gateway target을 확인할 수 없는 MCP 자산이에요: {assets}",
        params=("assets",),
        note="dev 크리덴셜 포함 ZIP 다운로드 전용 게이트고, 자산 이름 «목록» 을 실어요. 481행과 사건은 비슷하지만 경로·상태 축이 달라 문장이 따로예요(여기는 자산 여러 개를 한 번에 알려줘요).",
    ),
    _spec(
        "playground.harness_binding_incomplete",
        "Harness execution binding이 불완전해요.",
        note="대응 코드가 없어요. 다만 harness 실행모드는 폐기 결정(2026-08-22, IH-102)이라 코드를 새로 만들 값어치가 있는지 자체가 판단 대상이에요 — 폐기되면 이 분기도 사라져요.",
    ),
    _spec(
        "playground.invoke_timeout",
        "agent 응답이 {timeout}초 안에 오지 않았어요.",
        params=("timeout",),
        note="레지스트리에 invoke 타임아웃 코드가 없어요. deploy.verify_timeout 은 배포 검증용이고, playground.invoke_failed(「에이전트를 호출하지 못했어요」)로 접으면 _default_http_post 의 docstring 이 명시한 구분",
    ),
    _spec(
        "playground.logs_owner_or_admin_only",
        "런타임 로그는 자산 소유자와 어드민만 볼 수 있어요.",
        note="common.forbidden(「이 작업을 할 권한이 없어요」)은 «누가» 볼 수 있는지를 지워요. 이 라우트는 어드민을 일부러 포함한 경계(IH-187, docstring 1400-1408행)이고, 웹은 403 을 영구 실패로 보고 폴링을 멈추므로(useRuntime",
    ),
    _spec(
        "playground.mcp_asset_id_required",
        "MCP 자산 ID가 필요해요: {tool}",
        params=("tool",),
        note="레지스트리에 「자산 ID 누락」 코드가 없어요. common.field_required(「수정할 필드를 하나 이상 지정해야 해요」)는 PATCH 용 문장이라 뜻이 달라요. 도구 이름은 여러 도구를 고른 사용자가 «어느» 도구가 문제인지 아는 유일한 단서라 params ",
    ),
    _spec(
        "playground.mcp_asset_not_approved",
        "승인된 MCP 자산만 선택할 수 있어요: {tool}",
        params=("tool",),
        note="「승인 안 된 자산 선택」 코드가 없어요. authorization.tool_not_approved 는 도구 «호출» 인가(④)의 문장이라 여기(스캐폴드 시점의 자산 상태 검사)와 다른 층이에요. 잘못 쓰면 사용자가 도구 승인 화면을 찾아 헤매요.",
    ),
    _spec(
        "playground.mcp_asset_not_found",
        "MCP 자산을 찾을 수 없어요: {tool}",
        params=("tool",),
        note="catalog.asset_not_found 는 params 가 없어서 도구 이름이 문장에서 사라져요. 스캐폴드 요청은 도구를 N개 싣고 오므로 이름이 빠지면 어느 도구를 고쳐야 하는지 알 수 없어요(상태도 404 가 아니라 422 — 요청 본문의 결함이에요).",
    ),
    _spec(
        "playground.mcp_endpoint_missing",
        "MCP endpoint가 없어요: {tool}",
        params=("tool",),
        note="mcp.endpoint_unreachable(「MCP endpoint에 연결하지 못했어요: {endpoint}」)는 연결을 «시도했다» 는 뜻이에요. 여기는 descriptor 에 endpoint 가 아예 없는 상태라 연결 시도조차 없었어요. 게다가 그 코드의 para",
    ),
    _spec(
        "playground.mcp_gateway_target_ledger_invalid",
        "MCP Gateway Target 원장이 올바르지 않아요: {tool}",
        params=("tool",),
        note="McpGatewayTargetError 를 사용자 문장으로 옮긴 자리인데 레지스트리에 Gateway Target 원장 결함 코드가 없어요. mcp.tool_not_in_ledger 는 도구 «이름» 이 원장에 없는 경우라 다른 사건이에요.",
    ),
    _spec(
        "playground.mcp_operation_list_invalid",
        "MCP operation 목록이 올바르지 않아요: {tool}",
        params=("tool",),
        note="inlineContent 가 JSON 으로 파싱되지 않는 경우예요. 레지스트리에 대응 코드가 없고, 아래 453행의 「확인할 수 없어요」(목록이 비어 미관측)와 «다른» 사건이라 한 코드로 합치면 안 돼요.",
    ),
    _spec(
        "playground.mcp_operation_list_unobservable",
        "MCP operation 목록을 확인할 수 없어요: {tool}",
        params=("tool",),
        note="파싱은 됐지만 operation 이 0개 — 미관측이에요. 440행(파싱 실패)과 구분해야 해요. mcp.descriptor_unobservable 은 승인 경로의 문장(「승인할 수 없어요」)이라 이 화면(스캐폴드 생성)에서는 엉뚱한 처방이 돼요.",
    ),
    _spec(
        "playground.mcp_operation_required",
        "MCP operation을 하나 이상 선택해야 해요: {tool}",
        params=("tool",),
        note="빈 목록을 전체로 확장하지 않고 거부하는 규칙(ToolInput.operations 주석)이에요. common.field_required 는 「수정할 필드」 문장이라 뜻이 달라요.",
    ),
    _spec(
        "playground.mcp_operation_target_unresolved",
        "MCP operation의 Gateway target을 확인할 수 없어요: {tool}",
        params=("tool",),
        note="target_index.select 실패 — operation → Gateway Target 매핑이 없는 상태예요. domain_rule.tool_unknown 은 Cedar 도메인 규칙 저장 경로의 문장이라 다른 도메인이에요.",
    ),
    _spec(
        "playground.mcp_operation_unknown",
        "승인된 MCP에 없는 operation이에요: {operations}",
        params=("operations",),
        note="mcp.tool_not_in_ledger 는 {tool} 하나를 받는 원장 조회 실패 문장이고, 여기는 승인된 descriptor 대비 «여러» operation 이름의 차집합을 알려줘요. 목록을 params 로 실을 코드가 필요해요.",
    ),
    _spec(
        "playground.reply_text_missing",
        "에이전트가 응답 텍스트를 주지 않았어요. agent 로그를 확인해 주세요.",
        note="playground.invoke_failed(「에이전트를 호출하지 못했어요」)는 여기서 거짓이에요 — HTTP 200 이고 A2A error 도 없어요. agent 턴이 텍스트 없이 끝난 거예요(IH-70, 2026-08-21 실측). _extract_reply_tex",
    ),
    _spec(
        "playground.request_too_large",
        "요청이 너무 커서 에이전트에 전달되지 못했어요.",
        note="playground.input_too_large 는 「대화 기억에 저장하지 못했어요」 — AgentCore CreateEvent 413 (메모리 쓰기 실패) 전용이고, 이건 요청 자체가 agent 에 도달하지 못한 HTTP 413 이에요. 원인·처방이 달라요(remed",
    ),
    _spec(
        "playground.user_token_expiring",
        "로그인 토큰의 남은 시간이 에이전트 최대 실행시간보다 짧아요.",
        note="아직 만료되지 않았어요 — 남은 수명이 동기 invoke 상한(INVOKE_TIMEOUT_SECONDS=300초)보다 짧아서 «호출 도중» 만료될 상태예요. auth.session_expired 는 이미 만료됐다고 말해서 사용자가 「방금 로그인했는데?」로 읽어요. 쓰이",
    ),
    _spec(
        "playground.user_token_expiry_unknown",
        "로그인 토큰의 만료 시각을 확인할 수 없어요.",
        note="auth.session_expired 는 「세션이 만료됐어요」로 만료를 «단정» 해요. 이건 만료 시각을 «관측하지 못한» 상태(require_user_token_lifetime 의 valid_expiry 실패, 335행)라 미관측을 만료로 접는 셈이에요 — AGENT",
    ),
    _spec(
        "playground.user_token_not_forwarded",
        "검증된 사람 토큰을 Runtime에 전달할 수 없어요.",
        note="Authorization 헤더가 bearer 가 아닌 경우예요(ADR-0101 relay 전제 불충족). auth.session_expired 도 common.forbidden 도 이 상태를 설명하지 못해요 — 권한 문제도 만료도 아니고 「검증된 토큰이 이 요청에 없다",
    ),
    # ── 거버넌스·승인 (추가) ──────────────────────────────────────────────────────
    _spec(
        "governance.approval_block_reason_unparseable",
        "해석할 수 없는 차단 사유가 기록돼 있어요: {reason}",
        params=("reason",),
        note="A stored reason that no longer exists in ApprovalBlockReason — deliberately surfaced rather than dropped ('원장은 코드보다 오래 살아요'). No registry code covers ",
    ),
    _spec(
        "governance.approval_block_responsibility_contacts_missing",
        "production 승인에 필요한 담당자 정보가 아직 없어요 — {contacts}.",
        params=("contacts",),
        note="governance.responsibility_incomplete ('담당자 연락처가 비어 승인을 진행할 수 없어요.') asserts both contacts are EMPTY, but this block also fires when a contact is ",
    ),
    _spec(
        "governance.approval_block_responsibility_unobservable",
        "담당자 정보를 조회하지 못했어요({error_type}) — 비어 있다는 뜻이 아니라 확인 자체를 못 했어요.",
        params=("error_type",),
        note="There is no 'unobservable' counterpart to governance.responsibility_incomplete in the registry. Reusing the incomplete code here is exactly the ADR-00",
    ),
    _spec(
        "governance.approval_block_status_transition_failed",
        "게이트 판정({verdict})은 났지만 상태를 {target}로 바꾸지 못했어요({error_type}: {error}).",
        params=("verdict", "target", "error_type", "error"),
        note="No registry code exists for STATUS_TRANSITION_FAILED (verdict decided, registry write refused). ⚠️ Note for whoever adds it: the current sentence inte",
    ),
    _spec(
        "governance.approval_block_unreadable",
        "차단 사유를 읽지 못했어요 — 원장 조회에 실패했어요.",
        note="BLOCK_UNOBSERVABLE has no registry code. This is the one sentence in either of my files that is composed at READ time (not replayed from the ledger), ",
    ),
    _spec(
        "governance.contact_owner_invalid",
        "담당자 연락처 형식이 올바르지 않아요",
        note="Per-slug contact label (owner_contact_invalid). Distinct from 'empty' — collapsing the two into governance.responsibility_incomplete would misstate wh",
    ),
    _spec(
        "governance.contact_owner_missing",
        "담당자 연락처가 비어 있어요",
        note="One of five per-slug display labels. These are the best-shaped candidates in the whole file — the response already carries the raw slugs in `missing_c",
    ),
    _spec(
        "governance.gate_none_applicable",
        "이 자산에 적용할 게이트가 없어 자동 판정 대상이 아니에요.",
        note="governance.gate_pending ('스캔 게이트 결과를 기다리고 있어요.') would say the opposite of the truth here: nothing is being waited for — there is no countable gate at",
    ),
    _spec(
        "governance.gate_rejected_required_failed",
        "필수 게이트가 미통과라 자동 반려됐어요 — {names}.",
        params=("names",),
        note="governance.gate_rejected ('스캔 게이트가 반려했어요.') loses which required gates failed, and also loses the 'auto' qualifier that distinguishes this from an adm",
    ),
    _spec(
        "governance.gate_undecided",
        "게이트 판정이 아직 확정되지 않았어요 — {parts}.",
        params=("parts",),
        note="governance.gate_pending drops the assembled `parts` — which stages are unfinished (with their state) and which warn gates failed. That list is the act",
    ),
    _spec(
        "governance.rescan_base_scan_failed",
        "스캔 자체가 실패한 상태예요. 부분 재시도 대신 전체 재스캔을 실행하세요.",
        note="This is the one refusal governance.rescan_partial_refused arguably fits, but it drops the *reason* (the base scan carries SOURCE_MISSING/SCANNER_ERROR",
    ),
    _spec(
        "governance.rescan_needs_completed_scan",
        "완료된 스캔이 없어요. 먼저 전체 스캔을 실행하세요.",
        note="governance.rescan_partial_refused ('일부만 다시 스캔할 수 없어요. 전체 재스캔을 실행해 주세요.') is the closest, but it prescribes a *re*scan while this refusal means there i",
    ),
    _spec(
        "governance.rescan_tool_not_applicable",
        "이 자산엔 해당 도구의 검사 대상이 없어요(해당 없음).",
        note="This is the not_applicable state (ADR-0037 §4: not_applicable ≠ unknown ≠ fail). No registry code expresses it, and governance.rescan_partial_refused ",
    ),
    _spec(
        "governance.rescan_tool_not_in_gates",
        "이 자산의 게이트에 없는 도구예요: {tool_id}",
        params=("tool_id",),
        note="Nothing in the registry means 'that tool is not part of this asset's gate set'. Rendering it as governance.rescan_partial_refused would give the user ",
    ),
    _spec(
        "governance.rescan_tool_tier_cell_missing",
        "이 도구의 등급 셀이 없어요: {tool_id}",
        params=("tool_id",),
        note="A tier-matrix configuration gap (the tool has no cell in this asset's tier), which is an admin-config fact, not a 'run a full rescan' fact. No registr",
    ),
    # ── 커넥터 (추가) ──────────────────────────────────────────────────────────
    _spec(
        "connector.asset_owner_contact_required",
        "자산 책임자(연락 대상)가 필요해요.",
        note="governance.responsibility_incomplete 는 「담당자 연락처가 비어 자동 승인을 멈췄어요」 로 승인 게이트 문장이라 이 등록 입력 거부와 사건이 다름.",
    ),
    _spec(
        "connector.client_id_has_whitespace",
        "client id 에 공백이 들어 있어요. 앞뒤가 잘려 붙여넣어졌는지 확인해 주세요.",
        note="붙여넣기 오류를 가리키는 전용 처방이 담긴 문장이고 대응 코드가 없음.",
    ),
    _spec(
        "connector.client_id_looks_like_an_email",
        "client id 자리에 이메일을 넣지 마세요. 외부 서비스에서 OAuth 앱을 만들면 발급되는 식별자예요 — 회원님의 계정 아이디가 아니에요.",
        note="개인정보가 인가 원장에 들어가는 것을 막는 전용 안내문이고(2026-09-09 라이브 e2e 결함), 레지스트리에 대응 코드가 없음.",
    ),
    _spec(
        "connector.client_id_required",
        "외부 앱의 client id 가 필요해요.",
        note="필드 누락 코드가 없음. common.field_required 는 「수정할 필드를 하나 이상 지정해야 해요」 라는 PATCH 전용 문장이라 뜻이 다름. connector.validation_failed 로 감싸면 {reason} 에 한국어 문장이 그대로 들어가 영어 ",
    ),
    _spec(
        "connector.client_id_too_short",
        "client id 가 너무 짧아요. 외부 서비스가 발급한 값을 그대로 붙여넣어 주세요.",
        note="길이 조건과 처방이 함께 있는 문장이고 대응 코드가 없음.",
    ),
    _spec(
        "connector.connector_id_invalid",
        "커넥터 이름에서 영문 소문자·숫자·하이픈으로 된 식별자를 만들 수 없어요.",
        note="deploy.name_invalid 는 「「{name}」 에는 쓸 수 없는 문자가 있어요」 로 배포 agent 이름 도메인 문장이고, 여기는 슬러그 생성 실패라 대상과 조건이 다름.",
    ),
    _spec(
        "connector.consent_portal_not_ready",
        "동의 화면이 아직 준비되지 않아서 커넥터를 등록할 수 없어요.",
        note="connector.consent_incomplete 는 「동의 포털에서 마친 뒤 다시 확인해 주세요」 라는 처방인데, 이 거부는 포털 자체가 unconfigured·CREATING·FAILED 라 갈 곳이 없을 때 발생함. service.py:230-232 docstr",
    ),
    _spec(
        "connector.endpoint_invalid",
        "endpoint 는 `https://` 로 시작하는 주소여야 해요.",
        note="mcp.endpoint_unreachable 은 「연결하지 못했어요」 = 관측 실패이고, 이쪽은 입력 형식 거부라 관측을 주장하지 않음. 둘을 합치면 도달 시도조차 안 한 것을 「연결 실패」로 말하게 됨.",
    ),
    _spec(
        "connector.endpoint_required",
        "MCP endpoint 가 필요해요.",
        note="필수 입력 코드가 없음. 같은 문장이 connectors/router.py:124(내 파일 아님)의 probe 라우트에도 있어 한 코드로 둘을 덮을 수 있음.",
    ),
    _spec(
        "connector.field_immutable",
        "이 값은 등록 후에 바꿀 수 없어요. 새 커넥터로 등록해 주세요.",
        note="common.conflict_stale_read 는 다시 읽고 재시도하면 되는 낙관적 충돌이고, 이쪽은 재시도로 풀리지 않는 개명 불가임 — 처방이 반대라 뜻이 달라짐.",
    ),
    _spec(
        "connector.field_not_writable",
        "이 값은 관측값이라 직접 넣을 수 없어요.",
        note="「관측값이라 손입력 불가」 라는 이 저장소 특유의 사건이고(1라운드 리뷰 hand-typed-as-observation), 대응 코드가 없음.",
    ),
    _spec(
        "connector.id_taken",
        "같은 식별자({connector_id})를 쓰는 커넥터가 이미 있어요.",
        params=("connector_id",),
        note="catalog.name_taken 은 자산 이름 중복 문장이고, 이쪽은 Gateway Target 이름으로 굳는 커넥터 슬러그 충돌임(ADR-0084). 대상이 달라 영어 문장이 잘못 나감.",
    ),
    _spec(
        "connector.lifecycle_state_invalid",
        "모르는 커넥터 상태예요.",
        note="열거형 거부 코드가 없음.",
    ),
    _spec(
        "connector.name_required",
        "커넥터 이름이 필요해요.",
        note="필드별 필수 입력 코드가 레지스트리에 없음.",
    ),
    _spec(
        "connector.oauth_app_owner_required",
        "외부 OAuth 앱 소유자가 필요해요.",
        note="필드별 필수 입력 코드가 없음.",
    ),
    _spec(
        "connector.provider_already_created",
        "자격 provider 를 만든 뒤에는 provider 설정을 바꿀 수 없어요.",
        note="「AWS 자격 provider 가 이미 만들어졌다」 는 조건이 담긴 문장이고 대응 코드가 없음. field_immutable 과도 조건이 달라(생성 여부에 따라 열림) 합칠 수 없음.",
    ),
    _spec(
        "connector.provider_endpoint_required",
        "이 provider 는 {label} 을 직접 입력해야 해요.",
        params=("label",),
        note="issuer·authorization endpoint·token endpoint 세 필드를 label 로 꽂는 문장이고, 대응 코드가 없음. label 은 코드 쪽에서 필드 이름으로 렌더해야 함(현재는 서버가 한국어 라벨을 만듦).",
    ),
    _spec(
        "connector.provider_source_invalid",
        "provider 출처는 내장 vendor 또는 직접 입력 중 하나예요.",
        note="허용값 열거형 거부 코드가 없음. 같은 문장이 update 경로 service.py:693 에도 있어 한 코드가 두 곳을 덮음.",
    ),
    _spec(
        "connector.provider_vendor_endpoint_mismatch",
        "고른 provider 가 이 endpoint 의 인증 서버와 맞지 않아요. endpoint 를 확인하고 provider 를 다시 골라 주세요.",
        note="관측된 authorization server 와 사람이 고른 vendor 의 불일치라는 전용 사건이고(2026-09-09 Notion endpoint + Slack vendor 실측), 대응 코드가 없음.",
    ),
    _spec(
        "connector.provider_vendor_must_be_builtin",
        "직접 입력 provider 에 vendor 를 적으려면 내장 목록의 값이어야 해요.",
        note="같은 code 슬러그(provider_vendor_invalid)를 쓰지만 문장·조건이 위 항목과 다름(직접 입력 경로 한정). 코드 하나로 합치면 조건이 사라짐.",
    ),
    _spec(
        "connector.provider_vendor_unknown",
        "내장 provider 목록에 없는 vendor 예요.",
        note="vendor 열거형 거부 코드가 없음.",
    ),
    _spec(
        "connector.scope_list_invalid",
        "scope 목록은 문자열 배열이어야 해요.",
        note="본문 타입 거부 코드가 없음.",
    ),
    _spec(
        "connector.scope_not_supported",
        "provider 가 광고하지 않은 scope 를 고를 수 없어요.",
        note="provider 광고 목록(scopes_supported) 밖 scope 선택 거부이고 대응 코드가 없음. connector.provider_requires_auth 는 무인증 401 provider 를 등록 화면에서 못 받는다는 다른 사건임.",
    ),
    _spec(
        "connector.secret_rotation_owner_required",
        "client secret 교체 책임자가 필요해요.",
        note="필드별 필수 입력 코드가 없음.",
    ),
    _spec(
        "connector.tool_item_invalid",
        "도구 항목은 문자열 또는 객체여야 해요.",
        note="위 항목과 같은 슬러그(tool_list_invalid)지만 문장이 다름(항목 단위). 하나로 합치면 어느 층이 잘못됐는지가 사라짐.",
    ),
    _spec(
        "connector.tool_list_invalid",
        "도구 목록은 배열이어야 해요.",
        note="본문 타입 거부 코드가 없음.",
    ),
    # ── repo 연결 (추가) ──────────────────────────────────────────────────────
    _spec(
        "connection.capability_duplicate",
        "중복 capability예요: {name}",
        params=("name",),
        note="No code. Retired capability surface.",
    ),
    _spec(
        "connection.capability_inactive",
        "활성화되지 않은 capability가 포함되어 있어요.",
        note="No code. Retired capability surface.",
    ),
    _spec(
        "connection.capability_name_invalid",
        "capability 형식이 올바르지 않아요: {value}",
        params=("value",),
        note="No code; needs a {value} param. Retired capability surface.",
    ),
    _spec(
        "connection.capability_outside_ceiling",
        "Connection 상한 밖 capability예요: {name}",
        params=("name",),
        note="No code. Plural variant without a param at :1899 (\"Connection 상한 밖 capability가 포함되어 있어요.\"). Retired ceiling concept (ADR-0099).",
    ),
    _spec(
        "connection.capability_required",
        "capability를 하나 이상 지정해야 해요.",
        note="common.field_required says \"수정할 필드를 하나 이상 지정해야 해요\" — a different subject (fields vs capabilities). Retired capability surface.",
    ),
    _spec(
        "connection.not_active",
        "활성 Connection을 찾을 수 없어요.",
        note="Narrower than :1632 (exists but INACTIVE). Same ADR-0099 retirement caveat.",
    ),
    _spec(
        "connection.not_found",
        "Connection을 찾을 수 없어요.",
        note="5 sites: :1632, :1662, :1679, :1740, :1886. ⚠️ Connection/AccessConnection is retired by ADR-0099 decision 3 — a code here may be worth skipping rathe",
    ),
    # ── dev 크리덴셜·identity (추가) ────────────────────────────────────────────
    _spec(
        "identity.asset_capability_not_found",
        "Asset capability를 찾을 수 없어요.",
        note="Also at :1989. ⚠️ AssetCapability (⑤) is deleted by ADR-0099 decision 3 — IH-139 residue. Probably not worth a code.",
    ),
    _spec(
        "identity.asset_capability_rejected",
        "이 operation 의 자산 권한은 반려된 상태예요.",
        note="reason=asset_capability_rejected. Same retired ⑤ route. test_authorization_requests_api.py:699 asserts the reason slug only.",
    ),
    _spec(
        "identity.connection_inactive",
        "권한 그룹이 비활성이라 자산 권한을 만들 수 없어요.",
        note="reason=connection_inactive. Same retired ⑤ route.",
    ),
    _spec(
        "identity.connection_missing",
        "규약이 정한 권한 그룹이 원장에 없어요.",
        note="reason=connection_missing. Same retired ⑤ route as :3884.",
    ),
    _spec(
        "identity.iam_binding_not_found",
        "발급된 IAM 신원이 없어요.",
        note="common.not_found drops the subject.",
    ),
    _spec(
        "identity.iam_role_already_bound",
        "이 IAM role은 이미 다른 Agent에 연결돼 있어요.",
        note="Uniqueness conflict, not a stale read.",
    ),
    _spec(
        "identity.no_granted_capabilities",
        "권한 그룹에 상한 안의 활성 capability 가 없어요.",
        note="reason=no_granted_capabilities. Same retired ⑤ route.",
    ),
    _spec(
        "identity.policy_changed_since_review",
        "검토 이후 policy가 변경됐어요. 새 버전을 다시 확인해 주세요.",
        note="Also at :2006. I deliberately did NOT map this to common.conflict_stale_read: this is an approve/reject gate, and \"reload and try again\" would invite ",
    ),
    _spec(
        "identity.public_key_invalid",
        "Ed25519 공개키 형식이 올바르지 않아요.",
        note="No identity domain codes exist. Also at :1252.",
    ),
    _spec(
        "identity.sensitivity_not_mapped",
        "이 민감도에 대응하는 권한 그룹 규약이 없어요.",
        note="reason=sensitivity_not_mapped, on provision_chain_asset_capability — the ⑤ route ADR-0099 deleted and approve-chain no longer calls. Both the sensitiv",
    ),
    _spec(
        "identity.workload_assertion_required",
        "Runtime workload 증명이 필요해요.",
        note="Returned as a JSONResponse (not HTTPException) with WWW-Authenticate. auth.session_expired is a human session; this is a Runtime workload assertion. C",
    ),
    _spec(
        "identity.workload_identity_not_found",
        "등록된 workload identity가 없어요.",
        note="common.not_found drops the subject.",
    ),
    _spec(
        "identity.workload_identity_revoke_failed",
        "workload identity를 회수하지 못했어요. 다시 시도해 주세요.",
        note="Mirror of :1525 on the revoke path. Keeping them apart matters — a failed revoke means the key may still be live.",
    ),
    _spec(
        "identity.workload_identity_write_failed",
        "workload identity를 저장하지 못했어요. 다시 시도해 주세요.",
        note="common.unexpected loses the retry-is-safe guarantee (the write is a DynamoDB transaction, so nothing was half-written). That guarantee is why the sent",
    ),
    _spec(
        "identity.workload_managed_by_platform",
        "Agora가 배포한 Agent예요. workload 신원은 배포 파이프라인이 관리해요.",
        note="No identity domain codes exist. Also at :1233.",
    ),
    # ── 사용자 (추가) ──────────────────────────────────────────────────────────
    _spec(
        "user.disable_grant_revocation_failed",
        "grant 회수에 실패해 계정을 비활성화하지 않았어요. 다시 시도하세요.",
        note="No registry code covers \"grant revocation failed, so the account was deliberately left enabled\". The only candidate is common.unexpected (\"요청을 처리하지 못했",
    ),
    # ── 감사 (추가) ───────────────────────────────────────────────────────────
    _spec(
        "audit.event_not_found",
        "감사 이벤트를 찾을 수 없어요.",
        note="No audit domain in the registry. Also at :4708.",
    ),    # ── 2026-09-09 3차 — 적용 패스에서 요청된 나머지 두 코드 ──────────────────
    _spec(
        "connector.not_found",
        "커넥터를 찾지 못했어요.",
        note="폐기된 AccessConnection 의 `connection.not_found` 와 다른 자원임.",
    ),
    _spec(
        "mcp.sensitivity_change_state_drifted",
        "요청 상태나 도구 원장이 달라졌어요. 최신 상태를 다시 확인해 주세요.",
        note="`mcp.sensitivity_change_in_flight`(진행 중인 변경이 있음)와 다른 사실임 — 빌려 쓰면 진행 중인 변경이 없는 경우에도 있다고 말하게 됨.",
    ),
)

MESSAGE_CODES: Final[Mapping[str, MessageCodeSpec]] = {spec.code: spec for spec in _SPECS}


def sentence_arguments(sentence: str) -> frozenset[str]:
    """문장에 실제로 박힌 포맷 인자 이름을 뽑음.

    ``str.format`` 과 같은 문법을 봄 — ``{name}``·``{name!r}``·``{name:>3}`` 는 ``name``,
    ``{{`` 는 이스케이프라 인자가 아님. 인덱스 인자(``{0}``)는 이 레지스트리에서 쓰지 않으므로
    이름이 비면 무시함.
    """
    from string import Formatter

    names: set[str] = set()
    for _, field_name, _, _ in Formatter().parse(sentence):
        if not field_name:
            continue
        # `{a.b}`·`{a[0]}` 의 최상위 이름만 취함.
        base = field_name.split(".")[0].split("[")[0]
        if base and not base.isdigit():
            names.add(base)
    return frozenset(names)


def _validate_specs(specs: tuple[MessageCodeSpec, ...]) -> list[str]:
    """정의 자체의 결함을 «값으로» 돌려줌.

    테스트가 음성 대조를 세울 수 있게 예외를 던지지 않고 목록을 돌려줌 — 검사 로직이 import
    부작용 안에만 있으면 「이 검사가 정말 무엇을 잡는가」를 확인할 방법이 없음
    (AGENTS.md 「Validate the measuring instrument」).

    잡는 결함 네 가지:
      ① 코드 중복
      ② 선언한 ``params`` 가 문장에 없음 — 값이 화면에 안 나타남. 2026-09-09 실제로 15건 발생.
      ③ 문장이 쓰는 인자를 선언하지 않음 — 호출부가 안 넘겨서 포맷이 실패하고 폴백 문장이 나감.
      ④ 문장이 비었거나 코드 이름이 규칙에 안 맞음.
    """
    problems: list[str] = []
    seen: set[str] = set()

    for spec in specs:
        if spec.code in seen:
            problems.append(f"{spec.code}: 코드가 중복 정의됐어요")
        seen.add(spec.code)

        if "." not in spec.code:
            problems.append(f"{spec.code}: 코드는 `<도메인>.<사건>` 형태여야 해요")
        if spec.code != spec.code.lower():
            problems.append(f"{spec.code}: 코드는 소문자로 써요")

        if not spec.ko.strip():
            problems.append(f"{spec.code}: 한국어 문장이 비었어요")

        declared = frozenset(spec.params)
        used = sentence_arguments(spec.ko)
        for name in sorted(declared - used):
            problems.append(
                f"{spec.code}: params 에 {name!r} 을 선언했는데 문장에 {{{name}}} 이 없어요 "
                "— 그 값은 화면에 나타나지 않아요"
            )
        for name in sorted(used - declared):
            problems.append(
                f"{spec.code}: 문장이 {{{name}}} 을 쓰는데 params 에 없어요 "
                "— 호출부가 안 넘기면 폴백 문장이 나가요"
            )

    return problems


_SPEC_PROBLEMS: Final[list[str]] = _validate_specs(_SPECS)
if _SPEC_PROBLEMS:  # pragma: no cover - 정의 시점 사고 방지
    raise RuntimeError(
        "message code 정의에 문제가 있어요:\n" + "\n".join(f"  - {p}" for p in _SPEC_PROBLEMS)
    )


def known_code(code: str) -> bool:
    """등록된 코드인지. 라우터가 코드를 오타 낸 채 배포되는 걸 테스트로 막는 데 씀."""
    return code in MESSAGE_CODES


@dataclass(frozen=True)
class _Detail(Mapping[str, Any]):
    """``HTTPException(status, detail)`` 에 그대로 넘길 수 있는 매핑."""

    payload: dict[str, Any] = field(default_factory=dict)

    def __getitem__(self, key: str) -> Any:
        return self.payload[key]

    def __iter__(self):
        return iter(self.payload)

    def __len__(self) -> int:
        return len(self.payload)


def error_detail(
    code: str,
    *,
    params: Mapping[str, Any] | None = None,
    remediation: str | None = None,
    **extra: Any,
) -> dict[str, Any]:
    """코드가 실린 오류 detail 을 만듦.

    ``message`` 는 등록된 한국어를 ``params`` 로 포맷해서 채움 — 코드를 모르는 소비자가
    지금과 똑같은 문장을 계속 받게 하려는 것임(점진 이행).

    포맷이 실패하면(인자가 빠졌거나 문장에 여분의 중괄호가 있을 때) 포맷 전 원문을 넣음.
    여기서 예외를 던지면 «오류를 보고하는 경로» 가 죽어서, 사용자는 원래 오류 대신 500 을
    보게 됨. 오류 경로는 어떤 경우에도 자기 자신 때문에 실패하지 않아야 함.

    :param code: ``MESSAGE_CODES`` 의 키. 등록되지 않은 코드는 ``ValueError``.
    :param params: 문장에 꽂을 값. 웹이 ICU 인자로 씀.
    :param remediation: 사용자가 스스로 복구하는 방법. 문장이라 이것도 차차 코드화 대상.
    :param extra: ``record_id``·``action_url`` 처럼 화면이 쓰는 추가 필드.
    """
    spec = MESSAGE_CODES.get(code)
    if spec is None:
        raise ValueError(f"등록되지 않은 message code 예요: {code!r}")

    values = dict(params or {})
    try:
        message = spec.ko.format(**values) if values else spec.ko
    except (KeyError, IndexError, ValueError):
        message = spec.ko

    detail: dict[str, Any] = {"code": spec.code, "message": message}
    if values:
        detail["params"] = values
    if remediation:
        detail["remediation"] = remediation
    detail.update(extra)
    return detail


def message_code_catalog() -> dict[str, Any]:
    """웹 게이트가 읽는 내보내기 형태.

    한국어 문장까지 함께 내보내는 이유 — 웹 ``messages/ko/messageCodes.json`` 이 이 문장과
    같은지 대조해서, 백엔드 폴백과 화면 문구가 갈라지는 것을 잡음. 두 곳에 같은 문장이
    있는 건 중복이지만, 폴백을 지우면 코드를 모르는 소비자가 빈 문장을 받으므로 남김.
    """
    return {
        "version": 1,
        "codes": {
            spec.code: {
                "ko": spec.ko,
                "params": list(spec.params),
                **({"note": spec.note} if spec.note else {}),
            }
            for spec in _SPECS
        },
    }


if __name__ == "__main__":  # pragma: no cover - 개발용 내보내기
    import json
    import pathlib

    out = pathlib.Path(__file__).resolve().parents[3] / "message-codes.json"
    out.write_text(
        json.dumps(message_code_catalog(), ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"wrote {out} ({len(MESSAGE_CODES)} codes)")
