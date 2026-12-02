"""배포 agent 런타임 로그 조회 — Playground 로그 패널 백엔드.

Agora엔 배포된 agent의 CloudWatch 로그를 보는 경로가 없었어요. 그래서 MCP가
안 붙어도 사용자가 원인을 알 수 없었고(2026-07-27 실사용에서 드러남), 진단이
CLI 수동 작업이었어요.
"""
from agora.domains.playground.runtime_logs import (
    AgentRuntimeLogReader, log_group_for_runtime, runtime_id_from_arn,
    session_stream_prefixes,
)


class _Logs:
    """filter_log_events fake. pages로 페이지네이션을 흉내내요."""

    def __init__(self, pages=None, boom=False):
        self._pages = pages or [{"events": []}]
        self._i = 0
        self.boom = boom
        self.calls: list[dict] = []

    def filter_log_events(self, **kw):
        if self.boom:
            raise RuntimeError("AccessDeniedException")
        self.calls.append(kw)
        page = self._pages[min(self._i, len(self._pages) - 1)]
        self._i += 1
        return page


# 이 그룹의 세션 스트림 이름 규약 — 실측 `YYYY/MM/DD/[runtime-logs-<session_id>]<uuid>`.
# 리더는 **allowlist** 로 「세션 스트림 형태인가」를 보므로(IH-186), 픽스처도 프로덕션처럼
# 출처를 실어야 해요. 라이브 `filter_log_events` 는 `logStreamName` 을 항상 줘요(750/750).
_FIXTURE_STREAM = "2026/09/07/[runtime-logs-agora-fixture]abc"


def _ev(msg, ts, stream=_FIXTURE_STREAM):
    return {"message": msg, "timestamp": ts, "logStreamName": stream}


def _ev_without_origin(msg, ts):
    """출처를 못 읽은 이벤트. 라이브에서는 안 나오지만 계약상 다뤄야 해요."""
    return {"message": msg, "timestamp": ts}


def test_runtime_id_from_arn():
    arn = ("arn:aws:bedrock-agentcore:ap-northeast-2:1:runtime/"
           "market_advice_agent-rNHScc9Pm1")
    assert runtime_id_from_arn(arn) == "market_advice_agent-rNHScc9Pm1"
    assert runtime_id_from_arn("") == ""


def test_log_group_follows_agentcore_convention():
    """실측 로그그룹 규약 — 틀리면 항상 unavailable이 나와요."""
    assert (log_group_for_runtime("market_advice_agent-rNHScc9Pm1")
            == "/aws/bedrock-agentcore/runtimes/market_advice_agent-rNHScc9Pm1-DEFAULT")


def test_fetch_returns_lines_and_last_ts():
    logs = _Logs([{"events": [_ev("Tool #1: market-index___get_index_quote", 100),
                              _ev("POST / 200 OK", 200)]}])
    # IH-187: 커서가 도착 여유(`INGESTION_GRACE_MS`) 안쪽으로는 전진하지 않으니, `now` 를
    # 고정해서 이 fixture 의 ts(100·200)가 그 여유 **밖**이 되게 해요. 안 그러면 실제
    # 시간이 쓰여 두 값의 관계가 테스트마다 달라져요.
    r = AgentRuntimeLogReader(
        region="ap-northeast-2", client=logs, now_ms=lambda: 100_000,
    ).fetch("rt-1")
    assert r["log_status"] == "ok"
    assert "Tool #1: market-index___get_index_quote" in r["lines"]
    assert r["next_since_ms"] == 201, "다음 조회는 마지막 이벤트 이후부터"


def test_fetch_follows_pagination():
    """첫 페이지가 비어도 nextToken을 따라가요.

    회귀 방지: filter_log_events는 매칭 0건이어도 nextToken만 든 빈 페이지를
    반환해요(실측). 첫 페이지만 읽으면 로그가 있는데 empty로 오판해요.
    """
    logs = _Logs([
        {"events": [], "nextToken": "t1"},
        {"events": [], "nextToken": "t2"},
        {"events": [_ev("찾았다", 300)]},
    ])
    r = AgentRuntimeLogReader(region="ap-northeast-2", client=logs).fetch("rt-1")
    assert r["log_status"] == "ok"
    assert r["lines"] == ["찾았다"]
    assert len(logs.calls) == 3


def test_fetch_empty_when_no_events():
    r = AgentRuntimeLogReader(region="ap-northeast-2", client=_Logs()).fetch("rt-1")
    assert r["log_status"] == "empty"
    assert r["lines"] == []


def test_fetch_unavailable_on_client_error():
    """CloudWatch 오류는 흡수해요 — 로그를 못 읽는 게 화면을 깨면 안 돼요."""
    r = AgentRuntimeLogReader(region="ap-northeast-2", client=_Logs(boom=True)).fetch("rt-1")
    assert r["log_status"] == "unavailable"
    assert r["lines"] == []


def test_since_ms_is_passed_as_start_time():
    """증분 tail — 매 폴링마다 전체를 다시 읽지 않아요."""
    logs = _Logs([{"events": [_ev("새 줄", 500)]}])
    AgentRuntimeLogReader(region="ap-northeast-2", client=logs).fetch("rt-1", since_ms=400)
    assert logs.calls[0]["startTime"] == 400


def test_default_lookback_limits_first_fetch():
    """첫 조회는 최근 구간만 봐요 — 오래된 로그 전체를 훑으면 느려요."""
    logs = _Logs([{"events": [_ev("x", 1)]}])
    AgentRuntimeLogReader(region="ap-northeast-2", client=logs,
                          now_ms=lambda: 10_000_000).fetch("rt-1")
    assert logs.calls[0]["startTime"] == 10_000_000 - AgentRuntimeLogReader.LOOKBACK_MS


# ── 커서가 늦게 도착하는 줄을 건너뛰지 않아요 (IH-187) ──────────────────
#
# 실측 2026-09-07 (`cs_assistant-0k6tSH9WaA-DEFAULT`, `ingestionTime - timestamp`):
#
# | 이벤트 시각 | 도착 | 지연 |
# | 07:56:23 `strands.event_loop.streaming` (model) | 07:56:26 | **3.1초** |
# | 07:56:25 `Tool #3: …`                          | 07:56:26 | 1.1초 |
# | 07:56:31 `strands.event_loop.streaming` (model) | 07:56:36 | **4.7초** |
#
# `Tool #N` 은 `print()` 라 거의 즉시 도착하고 logging 줄은 3~5초 늦어요. 커서를
# `last_ts + 1` 로 올리면 **더 늦게 찍혔지만 먼저 도착한** TOOL 줄이 커서를 끌어올려서,
# 그보다 앞선 시각의 MODEL 줄은 다음 조회 창 밖으로 밀려 **영구히 안 보여요.**
# 그게 화면 `model 호출` 이 구조적으로 항상 `0` 이던 이유예요(파서가 아니라 커서).

def test_cursor_does_not_outrun_lines_that_are_still_arriving():
    """커서는 «지금» 이 아니라 도착 여유를 뺀 시점까지만 전진해요."""
    now = 10_000_000
    logs = _Logs([{"events": [_ev("Tool #3: x", now - 2_000)]}])
    r = AgentRuntimeLogReader(
        region="ap-northeast-2", client=logs, now_ms=lambda: now,
    ).fetch("rt-1", since_ms=now - 60_000)

    # 마지막 이벤트(2초 전) 뒤로 커서를 올리면, 3~5초 늦게 도착하는 같은 구간의 줄이
    # 사라져요. 그래서 커서는 `now - GRACE` 를 넘지 않아요.
    assert r["next_since_ms"] <= now - AgentRuntimeLogReader.INGESTION_GRACE_MS
    assert AgentRuntimeLogReader.INGESTION_GRACE_MS >= 5_000, (
        "실측 지연 4.7초보다 여유가 좁으면 model 줄이 다시 유실돼요"
    )


def test_cursor_still_advances_past_the_grace_window():
    """여유 구간보다 오래된 줄에서는 커서가 정상 전진해요 (음성 대조).

    이 단정이 없으면 위 가드가 커서를 영구히 붙잡아 **같은 줄을 무한히 재전송**하는
    변경도 통과해요.
    """
    now = 10_000_000
    old = now - 10 * 60 * 1000
    logs = _Logs([{"events": [_ev("Tool #1: x", old)]}])
    r = AgentRuntimeLogReader(
        region="ap-northeast-2", client=logs, now_ms=lambda: now,
    ).fetch("rt-1", since_ms=old - 1_000)

    assert r["next_since_ms"] == old + 1


def test_cursor_never_moves_backwards():
    """이벤트가 없으면 커서는 **정확히 그 자리** 예요 (codex 리뷰 2026-09-07).

    `>= start` 로만 단정하면 「이벤트가 없는데 `now` 로 전진」하는 구현도 통과해요 —
    그러면 아직 도착하지 않은 구간을 통째로 버려요. 되감기 금지와 전진 금지를 함께
    단정해야 이 가드에 이빨이 있어요.
    """
    now = 10_000_000
    logs = _Logs([{"events": []}])
    r = AgentRuntimeLogReader(
        region="ap-northeast-2", client=logs, now_ms=lambda: now,
    ).fetch("rt-1", since_ms=now - 1_000)

    assert r["next_since_ms"] == now - 1_000


# ── 커서는 «보낸 줄» 만 지나가요 (IH-187, codex 리뷰 2026-09-07) ──────────
#
# 옛 구현은 `raw_limit`(최대 1,000 이벤트)까지 읽고 응답은 `lines[-limit:]`(200줄)만
# 보내면서, 커서는 **읽은 전체** 의 최댓값으로 전진했어요. 그래서 앞쪽 800줄은 소비자에게
# 한 번도 가지 않고 영구히 유실됐어요 — IH-187 이 고친 것과 같은 계열의 유실이에요.

class _TimeAwareLogs:
    """`startTime` 을 **실제로 적용하는** fake. 유실을 재현하려면 이게 필요해요.

    `_Logs` 는 `startTime` 을 무시해서 「다음 폴링에 그 줄이 오는가」를 물을 수 없어요.
    """

    def __init__(self, events):
        self._events = sorted(events, key=lambda e: e["timestamp"])
        self.calls: list[dict] = []

    def filter_log_events(self, **kw):
        self.calls.append(kw)
        start = kw.get("startTime", 0)
        limit = kw.get("limit", 200)
        rows = [e for e in self._events if e["timestamp"] >= start]
        return {"events": rows[:limit]}


def test_no_line_is_skipped_when_a_window_holds_more_than_the_limit():
    """한 창에 1,005줄이 있어도 두 번의 폴링으로 **전부** 전달돼요."""
    now = 10_000_000
    base = now - 5 * 60 * 1000
    logs = _TimeAwareLogs([_ev(f"line-{i}", base + i) for i in range(1_005)])
    reader = AgentRuntimeLogReader(
        region="ap-northeast-2", client=logs, now_ms=lambda: now)

    first = reader.fetch("rt-1", since_ms=base)
    second = reader.fetch("rt-1", since_ms=first["next_since_ms"])

    delivered = first["lines"] + second["lines"]
    assert len(first["lines"]) == 1_000, "읽은 만큼 다 보내요 — 잘라내면 유실이에요"
    assert delivered == [f"line-{i}" for i in range(1_005)], (
        "커서가 안 보낸 줄을 지나쳤어요 — 그 줄은 다시 올 방법이 없어요"
    )


def test_the_cursor_tracks_the_last_delivered_line_not_the_last_event_read():
    """`fetch_group` 이 잘라낸 이벤트는 커서를 전진시키지 못해요.

    페이지네이션이 이 갈림길을 만들어요 — 루프는 `len(lines) >= limit` 일 때 멈추므로
    **마지막 페이지가 상한을 넘겨 읽혀요.** 넘긴 몫은 `lines[:limit]` 로 잘리는데,
    커서를 「읽은 전체의 최댓값」으로 잡으면 그 잘린 줄들을 지나쳐 영구히 유실돼요.
    """
    now = 10_000_000
    base = now - 5 * 60 * 1000
    # 600줄씩 두 페이지 = 1,200줄 읽고 1,000줄만 돌려줘요.
    events = [_ev(f"line-{i}", base + i) for i in range(1_200)]

    class _Paged:
        def __init__(self):
            self.calls: list[dict] = []

        def filter_log_events(self, **kw):
            self.calls.append(kw)
            page = len(self.calls) - 1
            rows = events[page * 600:(page + 1) * 600]
            out = {"events": rows}
            if page == 0:
                out["nextToken"] = "t1"
            return out

    r = AgentRuntimeLogReader(
        region="ap-northeast-2", client=_Paged(), now_ms=lambda: now,
    ).fetch("rt-1", since_ms=base)

    assert len(r["lines"]) == 1_000, "돌려주는 건 상한까지예요"
    assert r["lines"][-1] == "line-999"
    # 커서는 **보낸 마지막 줄** 다음이에요. `base + 1199 + 1` 이면 line-1000~1199 가
    # 소비자에게 한 번도 가지 않고 사라져요.
    assert r["next_since_ms"] == base + 999 + 1


def test_timestamps_ride_along_so_a_repeated_line_is_still_a_new_event():
    """같은 문자열이 두 번 찍히면 **시각으로 갈려요** (codex 리뷰 2026-09-07).

    소비자는 재전송을 걸러야 하는데, 줄 문자열만으로는 「재전송」과 「같은 문자열의 새
    이벤트」를 못 가려요 — 같은 도구를 두 턴에서 부르면 `Tool #1: x` 가 글자까지 같아요.
    """
    now = 10_000_000
    base = now - 60_000
    logs = _TimeAwareLogs([_ev("Tool #1: x", base), _ev("Tool #1: x", base + 30_000)])
    r = AgentRuntimeLogReader(
        region="ap-northeast-2", client=logs, now_ms=lambda: now,
    ).fetch("rt-1", since_ms=base)

    assert r["lines"] == ["Tool #1: x", "Tool #1: x"]
    assert r["timestamps"] == [base, base + 30_000], "시각이 판정 키예요"


def test_the_slice_never_cuts_a_millisecond_in_half():
    """같은 밀리초 안에서 자르면 남은 건이 다음 창(`T+1`)에서 영구히 빠져요.

    codex 리뷰 2라운드 지적. 커서가 `last_ts + 1` 이라 시각 `T` 를 가르는 순간
    「T 에 찍힌 나머지」는 다시 올 방법이 없어요.
    """
    now = 10_000_000
    base = now - 60_000
    # 앞 3건은 서로 다른 시각, 그 다음 4건이 **같은 밀리초** 예요.
    events = ([_ev(f"a{i}", base + i) for i in range(3)]
              + [_ev(f"b{i}", base + 10) for i in range(4)])

    class _Paged:
        def __init__(self):
            self.calls: list[dict] = []

        def filter_log_events(self, **kw):
            self.calls.append(kw)
            page = len(self.calls) - 1
            out = {"events": events[page * 5:(page + 1) * 5]}
            if page == 0:
                out["nextToken"] = "t1"
            return out

    from agora.shared.cloudwatch_logs import CloudWatchLogReader as ScanLogReader
    # limit=5 로 자르면 경계가 `base + 10` 그룹의 «가운데» 예요(a0·a1·a2·b0·b1).
    out = ScanLogReader(region="ap-northeast-2", stage="", client=_Paged()).fetch_group(
        "g", limit=5)

    assert out["lines"] == ["a0", "a1", "a2"], (
        "밀리초를 가르며 잘랐어요 — b* 중 일부가 영구 유실돼요"
    )
    assert out["last_ts"] == base + 2, "커서가 b* 그룹을 지나쳐요"


def test_a_whole_slice_inside_one_millisecond_still_advances():
    """`limit` 개 전부가 같은 밀리초면 «멈추지 않는» 쪽을 골라요 (되떨어짐).

    완결된 경계가 없으니 0건이 되는데, 그러면 커서가 제자리라 같은 구간을 영원히 다시
    읽어요. 그 교착보다 이 유실이 안전하다는 판단이에요 — 조건이 「한 밀리초에 limit 건」
    이에요.
    """
    now = 10_000_000
    base = now - 60_000
    events = [_ev(f"b{i}", base) for i in range(8)]

    class _Paged:
        def __init__(self):
            self.calls: list[dict] = []

        def filter_log_events(self, **kw):
            page = len(self.calls)
            self.calls.append(kw)
            out = {"events": events[page * 4:(page + 1) * 4]}
            if page == 0:
                out["nextToken"] = "t1"
            return out

    from agora.shared.cloudwatch_logs import CloudWatchLogReader as ScanLogReader
    out = ScanLogReader(region="ap-northeast-2", stage="", client=_Paged()).fetch_group(
        "g", limit=4)

    assert len(out["lines"]) == 4, "0건이 되면 커서가 멈춰 같은 구간을 영원히 읽어요"
    assert out["last_ts"] == base


def test_event_ids_ride_along_as_the_dedup_identity():
    """`eventId` 를 계약에 실어요 — 같은 밀리초의 동일 문자열을 가르는 유일한 키예요."""
    now = 10_000_000
    base = now - 60_000

    class _Ids:
        def filter_log_events(self, **kw):
            return {"events": [
                {"message": "Tool #1: x", "timestamp": base, "eventId": "e1",
                 "logStreamName": _FIXTURE_STREAM},
                {"message": "Tool #1: x", "timestamp": base, "eventId": "e2",
                 "logStreamName": _FIXTURE_STREAM},
            ]}

    r = AgentRuntimeLogReader(
        region="ap-northeast-2", client=_Ids(), now_ms=lambda: now,
    ).fetch("rt-1", since_ms=base)

    assert r["lines"] == ["Tool #1: x", "Tool #1: x"]
    assert r["event_ids"] == ["e1", "e2"]
    assert r["timestamps"] == [base, base]


def test_a_missing_id_column_does_not_borrow_someone_elses_identity():
    """길이가 어긋나면 그 컬럼만 통째로 버려요 — 짧은 쪽에 맞춰 zip 하면 줄이 사라져요."""
    now = 10_000_000
    base = now - 60_000

    class _Ragged:
        def filter_log_events(self, **kw):
            # eventId 가 첫 줄에만 있어요(옛 응답·부분 응답 모양).
            return {"events": [
                {"message": "A", "timestamp": base, "eventId": "e1",
                 "logStreamName": _FIXTURE_STREAM},
                {"message": "B", "timestamp": base + 1,
                 "logStreamName": _FIXTURE_STREAM},
            ]}

    r = AgentRuntimeLogReader(
        region="ap-northeast-2", client=_Ragged(), now_ms=lambda: now,
    ).fetch("rt-1", since_ms=base)

    assert r["lines"] == ["A", "B"], "줄이 사라지면 안 돼요"
    assert r["event_ids"] == ["e1", None], "없는 신원은 None 이고 남의 것을 물지 않아요"


def test_timestamps_stay_aligned_after_the_ping_filter():
    """핑을 걸러도 줄↔시각 짝이 어긋나지 않아요 — 어긋나면 판정 키가 남의 시각이에요."""
    now = 10_000_000
    base = now - 60_000
    logs = _TimeAwareLogs([
        _ev('INFO: "GET /ping HTTP/1.1" 200 OK', base),
        _ev("Tool #1: x", base + 10),
        _ev('INFO: "GET /ping HTTP/1.1" 200 OK', base + 20),
        _ev("Tool #2: y", base + 30),
    ])
    r = AgentRuntimeLogReader(
        region="ap-northeast-2", client=logs, now_ms=lambda: now,
    ).fetch("rt-1", since_ms=base)

    assert r["lines"] == ["Tool #1: x", "Tool #2: y"]
    assert r["timestamps"] == [base + 10, base + 30]
    # 걸러낸 핑도 커서를 전진시켜요 — 안 그러면 핑만 있는 구간에서 영원히 제자리예요.
    assert r["next_since_ms"] == base + 30 + 1


# ── 라우트 (소유권·미배포 처리) ────────────────────────────────────────

def _route_client(*, owner="myname", arn="arn:aws:bedrock-agentcore:x:1:runtime/rt-1",
                  reader=None):
    from fastapi.testclient import TestClient
    from fastapi import FastAPI
    from types import SimpleNamespace
    from agora.domains.playground.router import router
    from agora.domains.identity.middleware import IdentityMiddleware
    from agora.domains.identity.service import IdentityService
    from agora.shared import deps
    from agora.domains.catalog.registry.models import (
        RegistryRecord, DescriptorType, RecordStatus, RecordNotFound)

    class _Reg:
        def get_record(self, registry_id, record_id):
            if record_id == "missing":
                raise RecordNotFound("nope")
            d = {"agent": {}}
            if arn:
                d["agent"]["runtimeArn"] = arn
            return RegistryRecord(
                record_id=record_id, registry_id="rid", name="a",
                descriptor_type=DescriptorType.AGENT, version="1.0.0",
                status=RecordStatus.APPROVED, descriptors=d, owner_user=owner)

    class _Reader:
        def __init__(self): self.calls = []
        def fetch(self, runtime_id, *, limit, since_ms, include_health=False,
                  session_id=""):
            self.calls.append((runtime_id, limit, since_ms, session_id))
            return {"log_status": "ok", "lines": ["Tool #1: x"], "next_since_ms": 99}

    # registry는 deps._adapter가 SoT예요(setter 없음 — conftest도 직접 리셋해요).
    deps._adapter = _Reg()
    deps._registry_id = "rid"
    deps._backends_ready = True
    r = reader or _Reader()
    deps.set_runtime_log_reader(r)
    app = FastAPI()
    app.include_router(router)
    app.add_middleware(IdentityMiddleware, service=IdentityService(
        SimpleNamespace(stage="test", auth_mode="test")))
    return TestClient(app), r


def test_logs_route_returns_lines_for_owner():
    c, reader = _route_client()
    try:
        res = c.get("/api/playground/agents/rec1/logs",
                    headers={"x-agora-principal": "myname",
                             "x-agora-roles": "user"})
        assert res.status_code == 200
        assert res.json()["lines"] == ["Tool #1: x"]
        assert reader.calls[0][0] == "rt-1"          # ARN에서 runtime_id 도출
    finally:
        from agora.shared import deps
        deps._adapter = None
        deps._backends_ready = False
        deps.set_runtime_log_reader(None)


def test_the_route_hands_the_session_scope_to_the_reader():
    """라우트가 `session_id` 를 리더까지 **실제로** 넘겨요 (codex 리뷰 2026-09-07).

    ⚠️ 이 단정이 없으면 라우트에서 `session_id=""` 로 흘려도 **4,300여 테스트 전부
    초록** 이에요. 프론트는 계속 파라미터를 보내니 화면도 그대로이고, 서버만 조용히
    로그그룹 전체를 읽어요 — 이 PR 이 막으려는 바로 그 상태로 되돌아가요.
    """
    c, reader = _route_client()
    try:
        res = c.get(
            "/api/playground/agents/rec1/logs?session_id=agora-abc",
            headers={"x-agora-principal": "myname", "x-agora-roles": "user"})
        assert res.status_code == 200
        assert reader.calls[0][3] == "agora-abc", (
            "라우트가 세션 좌표를 리더에 안 넘겼어요 — 격리가 꺼져요")
    finally:
        from agora.shared import deps
        deps._adapter = None
        deps._backends_ready = False
        deps.set_runtime_log_reader(None)


def test_the_route_passes_no_scope_when_the_caller_gives_none():
    """음성 대조 — 파라미터가 없으면 빈 문자열이어야 해요(리더가 그걸로 갈라요)."""
    c, reader = _route_client()
    try:
        c.get("/api/playground/agents/rec1/logs",
              headers={"x-agora-principal": "myname", "x-agora-roles": "user"})
        assert reader.calls[0][3] == ""
    finally:
        from agora.shared import deps
        deps._adapter = None
        deps._backends_ready = False
        deps.set_runtime_log_reader(None)


def test_logs_route_forbids_non_owner():
    """남의 agent 로그는 못 봐요 — 내부 정보가 섞일 수 있어요.

    ⚠️ `x-agora-roles` 를 **반드시 명시**해요. 이 헤더가 없으면 test/dev 인증이
    기본값 `admin` 을 넣어서(`identity/service.py:56`) 아래 admin 우회 경로를 타고
    200 이 돼요 — 그러면 이 테스트가 이름만 남고 이빨은 사라져요.
    """
    c, _ = _route_client(owner="someone-else")
    try:
        res = c.get("/api/playground/agents/rec1/logs",
                    headers={"x-agora-principal": "myname",
                             "x-agora-roles": "user"})
        assert res.status_code == 403
    finally:
        from agora.shared import deps
        deps._adapter = None
        deps._backends_ready = False
        deps.set_runtime_log_reader(None)


def test_logs_route_allows_admin_on_someone_elses_agent():
    """어드민은 남의 agent 로그도 봐요 (IH-187).

    Playground 는 어드민이 남의 agent 를 «호출» 할 수 있게 열려 있는데
    (`authorize_agent_invoke`), 로그 조회만 소유자 전용이라 활동 트리의 model·도구·
    memory 축이 전부 403 으로 막혀 있었어요 — 대화는 되고 트리는 비는 상태였어요.
    """
    c, reader = _route_client(owner="someone-else")
    try:
        res = c.get("/api/playground/agents/rec1/logs",
                    headers={"x-agora-principal": "myname",
                             "x-agora-roles": "admin"})
        assert res.status_code == 200
        assert res.json()["lines"] == ["Tool #1: x"]
        assert reader.calls[0][0] == "rt-1"
    finally:
        from agora.shared import deps
        deps._adapter = None
        deps._backends_ready = False
        deps.set_runtime_log_reader(None)


def test_logs_route_not_deployed():
    """runtimeArn이 없으면 not_deployed — 에러가 아니라 상태로 알려줘요."""
    c, _ = _route_client(arn="")
    try:
        res = c.get("/api/playground/agents/rec1/logs",
                    headers={"x-agora-principal": "myname"})
        assert res.status_code == 200
        assert res.json()["log_status"] == "not_deployed"
    finally:
        from agora.shared import deps
        deps._adapter = None
        deps._backends_ready = False
        deps.set_runtime_log_reader(None)


def test_logs_route_passes_since_ms():
    c, reader = _route_client()
    try:
        c.get("/api/playground/agents/rec1/logs?since_ms=1234",
              headers={"x-agora-principal": "myname"})
        assert reader.calls[0][2] == 1234
    finally:
        from agora.shared import deps
        deps._adapter = None
        deps._backends_ready = False
        deps.set_runtime_log_reader(None)


# ── 헬스체크 노이즈 필터 ───────────────────────────────────────────────

def test_health_pings_are_filtered_by_default():
    """GET /ping이 화면을 도배하면 Tool 호출이 밀려나요(실측: 40줄 중 대부분이 핑)."""
    logs = _Logs([{"events": [
        _ev('INFO:     127.0.0.1:1 - "GET /ping HTTP/1.1" 200 OK', 10),
        _ev("Tool #1: market-index___get_index_quote", 20),
        _ev('INFO:     127.0.0.1:2 - "GET /ping HTTP/1.1" 200 OK', 30),
        _ev('INFO:     127.0.0.1:3 - "POST / HTTP/1.1" 200 OK', 40),
    ]}])
    r = AgentRuntimeLogReader(region="ap-northeast-2", client=logs).fetch("rt-1")
    assert r["lines"] == ["Tool #1: market-index___get_index_quote",
                          'INFO:     127.0.0.1:3 - "POST / HTTP/1.1" 200 OK']
    assert r["log_status"] == "ok"


def test_health_pings_visible_when_requested():
    logs = _Logs([{"events": [_ev('INFO: "GET /ping HTTP/1.1" 200 OK', 10)]}])
    r = AgentRuntimeLogReader(region="ap-northeast-2", client=logs).fetch(
        "rt-1", include_health=True)
    assert len(r["lines"]) == 1


def test_only_pings_reports_empty():
    """핑만 있으면 사용자에겐 빈 화면이라 empty로 알려줘요."""
    logs = _Logs([{"events": [_ev('INFO: "GET /ping HTTP/1.1" 200 OK', 10),
                              _ev('INFO: "GET /ping HTTP/1.1" 200 OK', 20)]}])
    # `now` 고정 이유는 `test_fetch_returns_lines_and_last_ts` 와 같아요 (IH-187).
    r = AgentRuntimeLogReader(
        region="ap-northeast-2", client=logs, now_ms=lambda: 100_000,
    ).fetch("rt-1")
    assert r["log_status"] == "empty"
    assert r["lines"] == []
    assert r["next_since_ms"] == 21, "핑도 커서는 전진시켜야 같은 구간을 또 읽지 않아요"


# ── IH-186: 공용 스트림 봉쇄 · 세션 스코프 · 바이트 예산 · 실패 사유 ──────────────────
#
# 실측 2026-09-07: 이 리더 한 호출이 3,226,404 bytes 를 돌려줬고 그중 3,114,153 bytes 가
# `otel-rt-logs` 스트림의 OTLP JSON 이었어요 — 도구 인자·도구 결과 원문(고객 이름·전화
# 번호·배송지)이 거기 있었어요. 화면엔 안 그려지지만 HTTP 응답으로 브라우저까지 갔어요.
#
# 그래서 이 절의 테스트는 「화면에 안 보인다」가 아니라 «응답 본문에 없다» 를 단정해요.

_PII_LINE = (
    '{"body":{"output":{"messages":[{"content":{"tool":{"result":'
    '"{\\"users\\":[{\\"phone\\":\\"010-0000-0000\\"}]}"}}]}}}'
)


def _ev_on(msg, ts, stream):
    return {"message": msg, "timestamp": ts, "logStreamName": stream}


_SESSION = "agora-11111111-1111-4111-8111-111111111111"
_SESSION_STREAM = f"1970/01/01/[runtime-logs-{_SESSION}]abc"


class _LogsWithStreams(_Logs):
    """`describe_log_streams` 까지 흉내내는 fake."""

    def __init__(self, pages=None, streams=None, describe_boom=False):
        super().__init__(pages)
        self._streams = streams if streams is not None else [_SESSION_STREAM]
        self.describe_boom = describe_boom
        self.describe_calls: list[dict] = []

    def describe_log_streams(self, **kw):
        if self.describe_boom:
            raise RuntimeError("AccessDeniedException")
        self.describe_calls.append(kw)
        prefix = kw.get("logStreamNamePrefix", "")
        return {"logStreams": [{"logStreamName": n} for n in self._streams
                               if n.startswith(prefix)]}


def test_shared_stream_lines_never_leave_this_route():
    """공용 `otel-rt-logs` 줄은 응답 **본문** 에 없어요 — 화면에서 빼는 게 아니에요."""
    logs = _Logs([{"events": [
        _ev_on("Tool #1: user-table-mcp-read___list_users", 10, _SESSION_STREAM),
        _ev_on(_PII_LINE, 20, "otel-rt-logs"),
    ]}])
    r = AgentRuntimeLogReader(
        region="ap-northeast-2", client=logs, now_ms=lambda: 100_000).fetch("rt-1")
    assert r["lines"] == ["Tool #1: user-table-mcp-read___list_users"]
    assert "010-0000-0000" not in "".join(r["lines"])
    assert r["shared_stream_lines_dropped"] == 1
    assert r["next_since_ms"] == 21, "걷어낸 줄도 커서는 전진시켜야 같은 구간을 또 안 읽어요"


def test_the_stream_allowlist_actually_has_teeth():
    """음성 대조 — 판정을 무조건 통과로 바꾸면 그 PII 줄이 응답에 **들어와요.**

    이 대조가 없으면 위 테스트가 「fixture 가 원래 그 줄을 안 준다」로도 초록이에요.
    """
    logs = _Logs([{"events": [
        _ev_on("Tool #1: x", 10, _SESSION_STREAM),
        _ev_on(_PII_LINE, 20, "otel-rt-logs"),
    ]}])

    class _NoFilter(AgentRuntimeLogReader):
        @classmethod
        def _is_session_stream(cls, stream, scoped_to):
            return True

    r = _NoFilter(
        region="ap-northeast-2", client=logs, now_ms=lambda: 100_000).fetch("rt-1")
    assert "010-0000-0000" in "".join(r["lines"]), (
        "판정을 통과로 바꿨는데도 PII 줄이 안 왔어요 — 위 테스트는 필터를 검증하지 않아요")
    assert r["shared_stream_lines_dropped"] == 0


def test_an_unknown_stream_name_is_not_trusted():
    """판정은 **allowlist** 예요 — 알려진 나쁜 이름 두 개를 거르는 게 아니에요.

    라이브 로그그룹 40개 표본에서 목록 밖 비세션 스트림 2개(`mo14-*-control`)를 실제로
    찾았어요. denylist 였다면 그 줄이 통과했을 거예요.
    """
    logs = _Logs([{"events": [
        _ev_on("Tool #1: x", 10, _SESSION_STREAM),
        _ev_on(_PII_LINE, 20, "mo14-negative-control"),
    ]}])
    r = AgentRuntimeLogReader(
        region="ap-northeast-2", client=logs, now_ms=lambda: 100_000).fetch("rt-1")
    assert r["lines"] == ["Tool #1: x"]
    assert r["shared_stream_lines_dropped"] == 1


def test_a_row_whose_origin_is_unobserved_is_dropped_and_disclosed_when_unscoped():
    """스코프 없이 부르면 출처 미관측 줄은 **안 보내요** — 그리고 그 사실을 밝혀요.

    그 줄이 공용 스트림 것이 아니라고 말할 근거가 없고, 공용 스트림에는 도구 인자·결과
    원문이 있어요. 「활동 없음」으로 읽히지 않게 사유를 실어요(ADR-0037 §4).
    """
    logs = _Logs([{"events": [_ev_without_origin(_PII_LINE, 20)]}])
    r = AgentRuntimeLogReader(
        region="ap-northeast-2", client=logs, now_ms=lambda: 100_000).fetch("rt-1")
    assert r["lines"] == []
    assert r["reason"] == "stream_origin_unobserved"
    assert r["shared_stream_lines_dropped"] == 1


def test_a_row_whose_origin_is_unobserved_still_rides_when_the_scope_guarantees_it():
    """세션 스코프를 걸었으면 CloudWatch 가 이미 걸러 줬어요 — 여기서 버리면 유실이에요."""
    logs = _LogsWithStreams([{"events": [_ev_without_origin("Tool #1: x", 10)]}])
    r = AgentRuntimeLogReader(
        region="ap-northeast-2", client=logs, now_ms=lambda: 100_000,
    ).fetch("rt-1", since_ms=0, session_id=_SESSION)
    assert r["lines"] == ["Tool #1: x"]
    assert r["reason"] == ""


def test_session_scope_asks_cloudwatch_for_that_session_stream_only():
    """세션을 주면 그 세션 스트림 이름만 CloudWatch 에 넘겨요 (IH-186)."""
    logs = _LogsWithStreams([{"events": [
        _ev_on("Tool #1: x", 10, _SESSION_STREAM)]}])
    r = AgentRuntimeLogReader(
        region="ap-northeast-2", client=logs, now_ms=lambda: 100_000,
    ).fetch("rt-1", since_ms=0, session_id=_SESSION)
    assert r["session_scoped"] is True
    assert logs.calls[0]["logStreamNames"] == [_SESSION_STREAM]
    # 접두어에 «날짜» 가 들어가야 해요 — 스트림 이름이 날짜로 시작해서, 세션 id 만으로는
    # `logStreamNamePrefix` 검색이 0건이에요.
    assert logs.describe_calls[0]["logStreamNamePrefix"].startswith("1970/01/01/")
    assert _SESSION in logs.describe_calls[0]["logStreamNamePrefix"]


def test_a_session_with_no_stream_does_not_fall_back_to_the_whole_group():
    """스트림을 못 찾으면 `empty` + 사유예요 — 그룹 전체로 되떨어지면 남의 세션을 붙여요."""
    logs = _LogsWithStreams([{"events": [_ev_on("남의 세션 줄", 10, "other")]}],
                            streams=[])
    r = AgentRuntimeLogReader(
        region="ap-northeast-2", client=logs, now_ms=lambda: 100_000,
    ).fetch("rt-1", since_ms=0, session_id=_SESSION)
    assert r["log_status"] == "empty"
    assert r["reason"] == "session_stream_not_found"
    assert r["lines"] == []
    assert logs.calls == [], "스트림이 없으면 로그를 읽으러 가지도 않아요"


def test_an_unreadable_stream_lookup_is_unavailable_not_empty():
    """조회 실패는 «없다» 가 아니라 «못 물어봤다» 예요 (ADR-0037 §4)."""
    logs = _LogsWithStreams(describe_boom=True)
    r = AgentRuntimeLogReader(
        region="ap-northeast-2", client=logs, now_ms=lambda: 100_000,
    ).fetch("rt-1", since_ms=0, session_id=_SESSION)
    assert r["log_status"] == "unavailable"
    # 사유가 `fetch_group` 과 같은 어휘라 권한 문제·throttle·부재를 갈라요.
    assert r["reason"] == "session_stream_read_failed"
    assert r["session_scoped"] is True, "세션으로 좁혔는데 「안 좁혔다」고 말하면 거짓이에요"


def test_the_byte_budget_stops_reading_and_says_so():
    """이벤트 «개수» 만 묶으면 응답이 MB 로 터져요 — 바이트 예산이 멈춰 세워요."""
    big = "x" * 5000
    logs = _Logs([{"events": [_ev_on(big, 10 + i, _SESSION_STREAM)
                              for i in range(50)]}])

    class _Tiny(AgentRuntimeLogReader):
        MAX_RESPONSE_BYTES = 10_000

    r = _Tiny(region="ap-northeast-2", client=logs,
              now_ms=lambda: 100_000).fetch("rt-1")
    body_bytes = sum(len(line.encode()) for line in r["lines"])
    # ⚠️ 실제값을 못박아요. `<= 15_000` 은 예산(10,000)의 1.5배라 「예산이 2배로 새는」
    # 회귀가 통과했어요(codex 리뷰 2026-09-07, 실험 2b).
    assert body_bytes == _Tiny.MAX_RESPONSE_BYTES, "예산 판정이 느슨해졌어요"
    assert r["more_available"] is True, "일찍 멈췄으면 화면이 「전부」를 주장하면 안 돼요"
    # 커서는 **돌려준 줄들** 의 최댓값이라 안 보낸 줄을 지나치지 않아요.
    assert r["next_since_ms"] <= 10 + len(r["lines"])


def test_an_empty_page_with_a_next_token_is_not_absence():
    """`filter_log_events` 는 매칭 0건에도 `nextToken` 을 줘요(실측) — 부재가 아니에요."""
    from agora.shared.cloudwatch_logs import CloudWatchLogReader as ScanLogReader

    class _EmptyThenToken:
        def __init__(self):
            self.n = 0

        def filter_log_events(self, **kw):
            self.n += 1
            return {"events": [], "nextToken": "t"}

    out = ScanLogReader(region="x", stage="", client=_EmptyThenToken()).fetch_group(
        "g", limit=5)
    assert out["log_status"] == "empty"
    assert out["more_available"] is True, "토큰이 남았는데 「없음」으로 접으면 안 돼요"


def test_failure_reason_tells_access_denied_from_a_missing_group():
    from botocore.exceptions import ClientError

    from agora.shared.cloudwatch_logs import CloudWatchLogReader as ScanLogReader

    def _raiser(code):
        class _C:
            def filter_log_events(self, **kw):
                raise ClientError({"Error": {"Code": code}}, "FilterLogEvents")
        return _C()

    for code, expected in (("AccessDeniedException", "access_denied"),
                           ("ResourceNotFoundException", "log_group_missing"),
                           ("ThrottlingException", "throttled")):
        out = ScanLogReader(region="x", stage="", client=_raiser(code)).fetch_group("g")
        assert out["log_status"] == "unavailable"
        assert out["reason"] == expected, f"{code} 사유가 뭉개졌어요"


def test_end_time_rides_to_cloudwatch():
    """과거 한 구간(감사 행 하나의 창)을 닫으려면 상한 시각이 필요해요."""
    from agora.shared.cloudwatch_logs import CloudWatchLogReader as ScanLogReader

    logs = _Logs([{"events": []}])
    ScanLogReader(region="x", stage="", client=logs).fetch_group(
        "g", start_time=1000, end_time=2000)
    assert logs.calls[0]["startTime"] == 1000
    assert logs.calls[0]["endTime"] == 2000


def test_a_misaligned_stream_column_is_dropped_whole():
    """길이가 어긋나면 그 컬럼만 통째로 버려요 — 남의 출처를 물면 안 돼요."""
    rows = AgentRuntimeLogReader._aligned_rows(
        {"lines": ["a", "b"], "timestamps": [1, 2], "event_ids": ["x", "y"],
         "stream_names": ["only-one"]})
    assert [r[3] for r in rows] == [None, None]
    assert [r[2] for r in rows] == ["x", "y"], "다른 컬럼은 살아 있어야 해요"


def test_stream_scope_with_no_targets_refuses_instead_of_reading_the_group():
    """`stream_names=[]` 는 「좁히라고 했는데 대상이 없음」 이에요 — 읽지 않아요."""
    from agora.shared.cloudwatch_logs import CloudWatchLogReader as ScanLogReader

    logs = _Logs([{"events": [_ev("남의 줄", 10)]}])
    out = ScanLogReader(region="x", stage="", client=logs).fetch_group(
        "g", stream_names=[])
    assert out["log_status"] == "unavailable"
    assert out["reason"] == "stream_scope_empty"
    assert logs.calls == []


# ── 접두어는 «지금» 을 앵커로 만들어요 (codex 리뷰 2026-09-07) ────────────────────
#
# 커서를 앵커로 쓰면 두 가지가 조용히 깨져요.
#   ⑴ 커서는 `now - 15초` 까지 전진하니, **자정 15초 뒤부터 전날 접두어가 빠져요** —
#      UTC 자정 = 09:00 KST 라 근무 시작을 걸친 대화가 그 뒤로 영구히 `empty` 예요.
#   ⑵ 창이 넓으면(`since_ms=0`) 오래된 쪽부터 날짜를 세서 **최근 날짜가 잘려요** —
#      1970 접두어를 묻고 오늘 스트림을 못 찾아요. 줄이 0건이면 커서도 안 움직이니
#      자력 복구가 없는 교착이에요.

_DAY_MS = 24 * 60 * 60 * 1000


def test_prefixes_always_cover_today_and_yesterday():
    """자정을 갓 넘긴 시점에도 전날 접두어가 남아요."""
    just_after_utc_midnight = 10 * _DAY_MS + 16_000   # 1970-01-11T00:00:16Z
    prefixes = session_stream_prefixes(_SESSION, now_ms=just_after_utc_midnight)
    assert prefixes == [
        f"1970/01/11/[runtime-logs-{_SESSION}]",
        f"1970/01/10/[runtime-logs-{_SESSION}]",
    ]


def test_an_ancient_cursor_does_not_push_today_out_of_the_prefix_window():
    """`since_ms=0` 이어도 오늘 접두어가 반드시 들어 있어요 — 교착 방지."""
    now = 10 * _DAY_MS
    prefixes = session_stream_prefixes(_SESSION, now_ms=now)
    assert any("1970/01/11/" in p for p in prefixes)
    assert not any("1970/01/01/" in p for p in prefixes), (
        "오래된 커서 쪽 날짜를 물으면 오늘 스트림을 못 찾아요")


def test_no_session_id_asks_for_nothing():
    assert session_stream_prefixes("", now_ms=10 * _DAY_MS) == []


def test_stream_names_are_reused_within_the_cache_window():
    """`DescribeLogStreams` 는 계정 5 TPS 라 4초 폴링이 곧 throttle 이에요."""
    logs = _LogsWithStreams([{"events": [_ev_on("Tool #1: x", 10, _SESSION_STREAM)]}])
    reader = AgentRuntimeLogReader(
        region="ap-northeast-2", client=logs, now_ms=lambda: 100_000)
    reader.fetch("rt-1", since_ms=0, session_id=_SESSION)
    first = len(logs.describe_calls)
    reader.fetch("rt-1", since_ms=0, session_id=_SESSION)
    assert len(logs.describe_calls) == first, "캐시가 안 걸려서 매 폴링마다 describe 를 쳐요"


def test_an_empty_stream_lookup_is_not_cached():
    """세션 첫 줄이 아직 없는 흔한 상태를 캐시하면 대화 시작 직후 1분간 로그가 안 보여요."""
    logs = _LogsWithStreams([{"events": []}], streams=[])
    reader = AgentRuntimeLogReader(
        region="ap-northeast-2", client=logs, now_ms=lambda: 100_000)
    reader.fetch("rt-1", since_ms=0, session_id=_SESSION)
    first = len(logs.describe_calls)
    reader.fetch("rt-1", since_ms=0, session_id=_SESSION)
    assert len(logs.describe_calls) > first


def test_a_truncated_stream_list_refuses_instead_of_reading_a_subset():
    """부분 목록으로 읽으면 빠진 스트림의 줄이 안 나오는데 커서는 전진해요 — 조용한 유실."""
    from agora.shared.cloudwatch_logs import CloudWatchLogReader as ScanLogReader

    class _EndlessStreams:
        def describe_log_streams(self, **kw):
            return {"logStreams": [{"logStreamName": _SESSION_STREAM}],
                    "nextToken": "more"}

        def filter_log_events(self, **kw):   # pragma: no cover - 불려선 안 돼요
            raise AssertionError("잘린 목록으로 읽으러 갔어요")

    client = _EndlessStreams()
    observed = ScanLogReader(
        region="x", stage="", client=client).describe_stream_names("g", prefix="p")
    assert observed.ok is True
    assert observed.complete is False, "페이지가 남았는데 완전하다고 말했어요"

    r = AgentRuntimeLogReader(
        region="ap-northeast-2", client=client, now_ms=lambda: 100_000,
    ).fetch("rt-1", since_ms=0, session_id=_SESSION)
    assert r["log_status"] == "unavailable"
    assert r["reason"] == "session_stream_scope_truncated"
    assert r["session_scoped"] is True


def test_too_many_session_streams_refuses_rather_than_silently_narrowing():
    """`logStreamNames` 는 100개 상한이에요 — 조용히 자르면 일부만 보여요."""
    from agora.shared.cloudwatch_logs import CloudWatchLogReader as ScanLogReader

    logs = _Logs([{"events": [_ev("x", 10)]}])
    out = ScanLogReader(region="x", stage="", client=logs).fetch_group(
        "g", stream_names=[f"s{i}" for i in range(101)])
    assert out["log_status"] == "unavailable"
    assert out["reason"] == "stream_scope_too_wide"
    assert logs.calls == []


def test_the_byte_budget_never_splits_a_millisecond():
    """예산에 걸려도 그 밀리초는 끝까지 담아요 — 가르면 남은 이벤트가 영구 유실이에요.

    커서의 다음 시작점이 `last_ts + 1` 이라, 시각 `T` 그룹의 가운데서 멈추면 남은 `T`
    이벤트는 다음 창에 안 잡혀요. 예산은 soft cap, 밀리초 경계가 hard rule 이에요.
    """
    big = "x" * 200_000
    logs = _TimeAwareLogs([
        _ev(big, 1000), _ev(big, 1000), _ev("Tool #1: 같은 밀리초", 1000),
        _ev("다음 밀리초", 1001),
    ])
    reader = AgentRuntimeLogReader(
        region="ap-northeast-2", client=logs, now_ms=lambda: 10_000_000)

    first = reader.fetch("rt-1", since_ms=1000)
    second = reader.fetch("rt-1", since_ms=first["next_since_ms"])

    delivered = first["lines"] + second["lines"]
    assert "Tool #1: 같은 밀리초" in delivered, (
        "예산이 밀리초를 갈라서 같은 시각의 줄이 영구히 사라졌어요")
    assert "다음 밀리초" in delivered
    assert first["more_available"] is True, "일찍 멈췄으면 하한임을 알려야 해요"
