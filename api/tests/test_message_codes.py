"""메시지 코드 레지스트리의 계약과 그 계측기.

이 파일의 절반은 «검사기를 검사» 함. 정의 검증기(`_validate_specs`)가 잡는다고 주장하는
결함을 실제로 잡는지 먼저 확인한 뒤에 실물 레지스트리를 단정함 — 계측기가 고장난 채로
실물이 초록이면 아무것도 검사하지 않은 것임(AGENTS.md).
"""

from __future__ import annotations

import json
import pathlib
import re

import pytest

from agora.shared.message_codes import (
    MESSAGE_CODES,
    MessageCodeSpec,
    error_detail,
    known_code,
    message_code_catalog,
    sentence_arguments,
)
from agora.shared import message_codes as mc

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]


# ---------------------------------------------------------------------------
# 계측기 먼저
# ---------------------------------------------------------------------------


def test_sentence_arguments_reads_format_fields_without_inventing_any():
    assert sentence_arguments("'{name}' 이름이 이미 있어요") == frozenset({"name"})
    assert sentence_arguments("인자 없음") == frozenset()
    assert sentence_arguments("{a} 와 {b}") == frozenset({"a", "b"})
    # `{{` 는 이스케이프라 인자가 아님 — 이걸 인자로 세면 정상 정의가 영구히 빨개짐.
    assert sentence_arguments("중괄호 {{literal}} 예요") == frozenset()
    # 포맷 스펙과 conversion 이 붙어도 이름만 뽑음.
    assert sentence_arguments("{count:>3} 개") == frozenset({"count"})
    assert sentence_arguments("{name!r} 이에요") == frozenset({"name"})


@pytest.mark.parametrize(
    ("spec", "expected_fragment"),
    [
        # ② 선언했는데 문장에 없음 — 2026-09-09 에 실제로 15건 발생한 결함
        (
            MessageCodeSpec(code="x.y", ko="값이 안 보여요", params=("name",)),
            "문장에 {name} 이 없어요",
        ),
        # ③ 문장이 쓰는데 선언 안 함
        (
            MessageCodeSpec(code="x.y", ko="{name} 이에요", params=()),
            "params 에 없어요",
        ),
        # ④ 빈 문장
        (MessageCodeSpec(code="x.y", ko="   "), "한국어 문장이 비었어요"),
        # ④ 코드 형태
        (MessageCodeSpec(code="noDot", ko="문장"), "`<도메인>.<사건>`"),
        (MessageCodeSpec(code="X.y", ko="문장"), "소문자로 써요"),
    ],
)
def test_negative_control_the_definition_validator_catches_each_defect(spec, expected_fragment):
    problems = mc._validate_specs((spec,))
    assert problems, f"이 결함을 못 잡아요: {spec}"
    assert any(expected_fragment in p for p in problems), problems


def test_negative_control_the_validator_catches_a_duplicate_code():
    spec = MessageCodeSpec(code="x.y", ko="문장")
    problems = mc._validate_specs((spec, spec))
    assert any("중복" in p for p in problems), problems


def test_negative_control_a_correct_spec_reports_nothing():
    # 항상 빨간 검사기는 검사기가 아님.
    assert mc._validate_specs((MessageCodeSpec(code="x.y", ko="{a} 예요", params=("a",)),)) == []
    assert mc._validate_specs((MessageCodeSpec(code="x.y", ko="인자 없어요"),)) == []


# ---------------------------------------------------------------------------
# 실물 레지스트리
# ---------------------------------------------------------------------------


def test_the_live_registry_has_no_definition_problems():
    assert MESSAGE_CODES, "빈 레지스트리는 공허하게 통과해요"
    assert mc._validate_specs(tuple(MESSAGE_CODES.values())) == []


def test_known_code_answers_for_registered_and_unregistered():
    assert known_code("common.unexpected")
    assert not known_code("common.this_does_not_exist")


def test_error_detail_carries_the_code_and_formats_the_fallback():
    detail = error_detail("deploy.runtime_name_taken", params={"name": "order-bot"})
    assert detail["code"] == "deploy.runtime_name_taken"
    assert detail["params"] == {"name": "order-bot"}
    # 폴백 문장에 값이 실제로 꽂혔는지 — 코드를 모르는 소비자가 읽는 문장이에요.
    assert "order-bot" in detail["message"]
    assert "{name}" not in detail["message"]


def test_error_detail_rejects_an_unregistered_code():
    # 오타 낸 코드로 배포되면 그 화면의 문장이 사라져요. 조용히 통과시키지 않아요.
    with pytest.raises(ValueError, match="등록되지 않은"):
        error_detail("nope.not_a_code")


def test_error_detail_never_raises_when_a_param_is_missing():
    """오류 경로는 자기 자신 때문에 실패하지 않아야 해요.

    인자를 빠뜨린 호출부가 있으면 500 이 아니라 포맷 전 원문이 나가야 해요 — 사용자가
    원래 오류 대신 500 을 보는 게 더 나쁜 결과예요.
    """
    detail = error_detail("deploy.runtime_name_taken", params={"wrong_key": "x"})
    assert detail["code"] == "deploy.runtime_name_taken"
    assert detail["message"]  # 비어 있지 않음
    assert "{name}" in detail["message"]  # 포맷 전 원문


def test_error_detail_passes_through_remediation_and_extra_fields():
    detail = error_detail(
        "governance.gate_rejected",
        remediation="위협리포트의 지적사항을 고친 뒤 새 버전을 올려 주세요.",
        record_id="abc123",
    )
    assert detail["remediation"]
    assert detail["record_id"] == "abc123"


# ---------------------------------------------------------------------------
# 내보낸 JSON 과 소스가 어긋나지 않는지
# ---------------------------------------------------------------------------


def test_the_exported_json_matches_the_source_registry():
    """`api/message-codes.json` 이 낡으면 웹 게이트가 «옛» 코드 목록을 검사해요.

    웹 카탈로그 대조 게이트가 이 파일을 읽으므로, 소스에 코드를 더하고 내보내기를 잊으면
    웹에 문장이 없는 코드가 조용히 통과해요 — 그 화면에는 문장 대신 코드가 보여요.
    """
    exported_path = REPO_ROOT / "api" / "message-codes.json"
    assert exported_path.exists(), (
        f"{exported_path} 가 없어요 — `uv run python -m agora.shared.message_codes` 로 만들어요"
    )

    exported = json.loads(exported_path.read_text(encoding="utf-8"))
    assert exported == message_code_catalog(), (
        "message-codes.json 이 소스와 달라요 — "
        "`uv run python -m agora.shared.message_codes` 로 다시 내보내요"
    )


# ---------------------------------------------------------------------------
# 라우터가 «실제로 실어 보내는» 코드가 등록된 것인지
# ---------------------------------------------------------------------------


def test_every_code_literal_in_the_source_is_registered():
    """`error_detail("오타.낸코드")` 를 배포 전에 잡아요.

    `error_detail` 은 등록되지 않은 코드에 `ValueError` 를 던지지만, 그 코드로 가는 분기를
    실행하는 테스트가 없으면 오타가 배포까지 살아남아요. 그 자리는 사용자가 오류를 보는
    순간이라 «그때» 500 이 되는 게 가장 나쁜 시점이에요.

    이 검사가 생긴 계기 — 2026-09-09 커넥터 라우터 변환에서 `detail["code"]` 단정 39개가
    빨개졌고, 그 39개가 «우연히» 코드 오타 게이트 역할을 하고 있었어요. 기대값을 갱신하면
    그 역할이 사라지므로 명시적인 게이트로 대체해요(워커 제안).

    기대값의 소유자는 레지스트리이고 검사 대상은 «소스의 리터럴» 이라 자기검증이 아니에요.
    """
    src_root = pathlib.Path(__file__).resolve().parents[1] / "src" / "agora"
    pattern = re.compile(r'error_detail\(\s*"([^"]+)"')

    found: dict[str, list[str]] = {}
    for path in src_root.rglob("*.py"):
        for match in pattern.finditer(path.read_text(encoding="utf-8")):
            found.setdefault(match.group(1), []).append(
                str(path.relative_to(src_root.parent.parent))
            )

    # 계측기 — 리터럴을 실제로 긁었는지. 0건이면 아래 단정이 공허해요.
    assert len(found) >= 50, f"코드 리터럴을 {len(found)}개만 찾았어요 — 정규식이 낡았어요"

    unknown = {code: files for code, files in found.items() if not known_code(code)}
    assert unknown == {}, (
        "등록되지 않은 코드를 실어 보내는 자리가 있어요 — 그 화면은 500 이 돼요:\n"
        + "\n".join(f"  {code} ← {', '.join(sorted(set(files)))}" for code, files in unknown.items())
    )


def test_negative_control_the_source_scan_catches_an_unregistered_code():
    """위 검사의 이빨 — 등록되지 않은 코드를 실제로 걸러내는지."""
    assert not known_code("nope.not_a_real_code")
    assert known_code("common.unexpected")
    # 정규식이 호출 형태를 실제로 잡는지(공백·개행 포함).
    pattern = re.compile(r'error_detail\(\s*"([^"]+)"')
    assert pattern.search('error_detail("a.b")').group(1) == "a.b"
    assert pattern.search('error_detail(\n    "c.d",\n)').group(1) == "c.d"
    assert pattern.search("error_detail(code_variable)") is None
