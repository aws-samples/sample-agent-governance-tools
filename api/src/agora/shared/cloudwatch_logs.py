"""Paginated CloudWatch log reads shared by runtime observability."""
from __future__ import annotations

from dataclasses import dataclass, field


# 페이지네이션 상한 — Lambda 로그그룹엔 오래된 START/END/REPORT가 대량이라 첫 페이지에
# 매칭이 없을 수 있어요(실측 2026-07-21: 매칭 9건이 7페이지 뒤에 있었음). nextToken을
# 따라가되, 폭주를 막게 상한을 둬요.
_MAX_PAGES = 40

# `filter_log_events` 의 `logStreamNames` 상한(AWS 문서). 넘으면 API 가 거부해요.
_MAX_STREAM_NAMES = 100


@dataclass(frozen=True)
class StreamNames:
    """`describe_log_streams` 관측 결과 — 「없음」·「잘림」·「못 읽음」을 갈라요."""

    names: tuple[str, ...] = field(default_factory=tuple)
    ok: bool = True
    complete: bool = True
    reason: str = ""


def _unavailable(reason: str) -> dict:
    """미관측 응답 — 부재가 아니라 «못 읽었다» 예요. 사유를 반드시 실어요."""
    return {"log_status": "unavailable", "lines": [], "timestamps": [],
            "event_ids": [], "stream_names": [], "more_available": False,
            "reason": reason, "last_ts": None}


def _failure_reason(exc: BaseException) -> str:
    """예외를 사유 슬러그로 바꿔요 — 문구가 아니라 «우리가 소유한 어휘» 예요.

    예전엔 모든 예외를 `unavailable` 한 값으로 접어서, 어드민 경로에서 권한 문제와
    throttle 과 그룹 부재를 구분할 수 없었어요. 슬러그는 AWS 문자열을 그대로 쓰지
    않아요(ADR-0113 — 화면 문장은 우리가 써요).
    """
    code = ""
    response = getattr(exc, "response", None)
    if isinstance(response, dict):
        error = response.get("Error")
        if isinstance(error, dict):
            code = str(error.get("Code") or "")
    known = {
        "AccessDeniedException": "access_denied",
        "AccessDenied": "access_denied",
        "ResourceNotFoundException": "log_group_missing",
        "ThrottlingException": "throttled",
        "LimitExceededException": "throttled",
        "TooManyRequestsException": "throttled",
        "InvalidParameterException": "invalid_query",
        "ValidationException": "invalid_query",
    }
    return known.get(code, "read_failed")






class CloudWatchLogReader:
    """Read bounded, paginated CloudWatch events and report coverage failures."""
    def __init__(self, *, region, stage, client=None) -> None:
        self._region = region
        self._stage = stage
        self._client = client

    def _logs(self):
        if self._client is None:
            import boto3
            self._client = boto3.client("logs", region_name=self._region)
        return self._client


    def describe_stream_names(self, log_group: str, *, prefix: str) -> StreamNames:
        """접두어로 로그 스트림 이름을 찾아요.

        **세 상태를 갈라요** (codex 리뷰 2026-09-07 — 처음엔 둘만 있었어요):

        - `ok=True, complete=True` — 이 접두어의 스트림을 다 봤어요(빈 리스트면 진짜 없음)
        - `ok=True, complete=False` — 페이지 상한에서 잘렸어요. **부분 목록으로 읽으면 빠진
          스트림의 줄이 안 나오는데 커서는 전진해요** — 조용한 유실이라 호출자가 거부해야
          해요
        - `ok=False` — 조회 실패예요. 사유 슬러그를 실어요(`fetch_group` 과 같은 어휘)

        「그런 스트림이 없다」와 「못 물어봤다」를 같은 값으로 접으면 부재로 읽혀요
        (ADR-0037 §4). 잘린 목록을 완전한 것처럼 쓰는 것도 같은 계열이에요.
        """
        names: list[str] = []
        try:
            token = None
            for _ in range(_MAX_PAGES):
                kwargs: dict = {
                    "logGroupName": log_group,
                    "logStreamNamePrefix": prefix,
                }
                if token:
                    kwargs["nextToken"] = token
                resp = self._logs().describe_log_streams(**kwargs)
                for s in resp.get("logStreams", []):
                    name = s.get("logStreamName")
                    if isinstance(name, str) and name:
                        names.append(name)
                token = resp.get("nextToken")
                if not token:
                    break
        except Exception as exc:
            return StreamNames(ok=False, reason=_failure_reason(exc))
        return StreamNames(names=tuple(names), complete=token is None)

    def fetch_group(self, log_group: str, *, filter_pattern: str = "",
                    start_time: int | None = None, end_time: int | None = None,
                    limit: int = 200, stream_names: list[str] | None = None,
                    max_bytes: int | None = None) -> dict:
        """로그그룹에서 라인을 읽어요. 스캔 도구·agent 런타임이 공용으로 써요.

        반환: {"log_status": ok|empty|unavailable, "lines": [...],
               "timestamps": [...], "event_ids": [...], "stream_names": [...],
               "last_ts": int|None, "more_available": bool, "reason": str}

        `timestamps`·`event_ids`·`stream_names`는 `lines`와 **같은 길이·같은 순서**예요
        (IH-187·IH-186). 없는 값은 `None`이에요. 리스트를 함께 잘라서 인덱스가 어긋나지
        않아요.

        `stream_names`는 그 줄이 «어느 스트림에서 왔나» 예요. AgentCore 런타임 로그그룹은
        스트림 이름에 세션 id 를 담으므로(`[runtime-logs-<session_id>]`, 실측 2026-09-07)
        이 컬럼이 곧 「이 줄이 누구 세션 것인가」의 좌표이고, 공용 `otel-rt-logs` 스트림을
        가려내는 유일한 근거예요(IH-186).

        `end_time`·`stream_names`는 «과거 한 구간·한 세션» 을 읽는 데 필요해요. 없으면
        `start_time` 이후 그룹 전체라, 감사 행 한 건의 창을 닫을 수 없어요.

        `max_bytes`는 응답 크기 예산이에요. 이벤트 «개수» 상한만 두면 한 줄이 수십 KB 인
        스트림에서 응답이 MB 단위로 터져요(실측 2026-09-07: 한 호출 3,226,404 bytes).
        상한에 걸리면 더 읽지 않고 `more_available=True` 로 알려요 — 커서는 **돌려준
        줄들의** 최댓값이라 안 보낸 줄을 지나치지 않아요.

        `more_available`은 「우리가 일찍 멈췄나」예요. `log_status="empty"` +
        `more_available=True` 는 **부재가 아니에요** — `filter_log_events` 는 매칭 0건에도
        `nextToken` 을 주고(실측), 페이지 상한·바이트 상한에서 멈출 수 있어요.

        `reason`은 실패 사유 슬러그예요. 예전엔 모든 예외를 `unavailable` 한 값으로 접어서
        AccessDenied·throttle·그룹 부재를 구분할 수 없었어요.

        `event_ids`는 CloudWatch `filter_log_events` 의 `eventId` 예요 — **이벤트의 진짜
        신원**이라 소비자의 중복 판정 키가 돼요. 시각+본문으로는 같은 밀리초에 찍힌 동일
        문자열 두 건을 못 가려요(codex 리뷰 2026-09-07).

        ⚠️ `last_ts`는 **돌려준 줄들의** 최댓값이에요 — 읽었지만 `limit`에 걸려 잘려나간
        이벤트는 세지 않아요(IH-187). 잘린 이벤트까지 세면 증분 tail 이 «안 보낸 줄» 을
        지나쳐서 그 줄이 영구히 유실돼요. 마지막 페이지는 `limit`을 넘겨 읽힐 수 있으니
        이 구분이 실제로 갈려요.

        ⚠️ 그리고 **같은 밀리초 안에서 자르지 않아요.** 증분 tail 의 다음 시작점은
        `last_ts + 1` 이라, 시각 `T` 인 이벤트 다섯 건의 가운데서 자르면 남은 세 건이
        다음 창(`T+1` 부터)에서 영구히 빠져요. 그래서 잘린 경우 마지막 «완결된» 밀리초
        까지만 돌려줘요.

        예외는 unavailable로 흡수해 UI를 막지 않아요.
        """
        kwargs: dict = {"logGroupName": log_group, "limit": limit}
        if filter_pattern:
            kwargs["filterPattern"] = filter_pattern
        if start_time is not None:
            kwargs["startTime"] = start_time
        if end_time is not None:
            kwargs["endTime"] = end_time
        if stream_names is not None:
            if not stream_names:
                # 스트림을 좁히라고 했는데 대상이 없어요. 그룹 전체를 읽으면 «좁혔다» 는
                # 주장이 거짓이 되니 읽지 않고 미관측으로 남겨요.
                return _unavailable("stream_scope_empty")
            # CloudWatch 상한이 100개예요. 넘으면 조용히 자르지 않고 사유로 남겨요.
            if len(stream_names) > _MAX_STREAM_NAMES:
                return _unavailable("stream_scope_too_wide")
            kwargs["logStreamNames"] = list(stream_names)
        lines: list[str] = []
        timestamps: list[int | None] = []
        event_ids: list[str | None] = []
        streams: list[str | None] = []
        byte_budget_hit = False
        total_bytes = 0
        try:
            token = None
            # 페이지네이션: filter_log_events는 매칭이 없어도 nextToken만 든 빈 페이지를
            # 반환해요(실측 2026-07-21: Lambda 로그그룹은 첫 페이지 0건, 매칭은 7페이지 뒤).
            # 첫 페이지만 보면 작은 그룹만 되고 큰 그룹은 empty로 오판돼요.
            # 원하는 라인 수를 채우거나 토큰이 끝날 때까지(상한) 따라가요.
            for _ in range(_MAX_PAGES):
                if token:
                    kwargs["nextToken"] = token
                resp = self._logs().filter_log_events(**kwargs)
                for e in resp.get("events", []):
                    message = e.get("message", "").rstrip("\n")
                    ts = e.get("timestamp")
                    ts = ts if isinstance(ts, int) else None
                    if max_bytes is not None and lines:
                        over = (
                            total_bytes + len(message.encode("utf-8", "ignore"))
                            > max_bytes
                        )
                        # ⚠️ 예산에 걸려도 **그 밀리초는 끝까지 담아요** (codex 리뷰
                        # 2026-09-07). 커서의 다음 시작점이 `last_ts + 1` 이라, 시각 `T`
                        # 그룹의 가운데서 멈추면 남은 `T` 이벤트가 다음 창에서 영구히
                        # 빠져요 — 예산이 «유실» 로 바뀌어요. 예산은 soft cap 이고 밀리초
                        # 경계가 hard rule 이에요.
                        if over and ts != timestamps[-1]:
                            byte_budget_hit = True
                            break
                    total_bytes += len(message.encode("utf-8", "ignore"))
                    lines.append(message)
                    timestamps.append(ts)
                    eid = e.get("eventId")
                    event_ids.append(eid if isinstance(eid, str) and eid else None)
                    stream = e.get("logStreamName")
                    streams.append(stream if isinstance(stream, str) and stream else None)
                token = resp.get("nextToken")
                if byte_budget_hit or not token or len(lines) >= limit:
                    break
        except Exception as exc:
            return _unavailable(_failure_reason(exc))
        # 더 읽을 게 남았나 — 남았다면 마지막 밀리초 그룹이 «다음 페이지로 이어질» 수
        # 있어요. 이어지는지 여기서는 알 수 없으니 잘라내는 쪽을 골라요(그 이벤트는 커서가
        # 그 시각 아래에 머물러서 다음 폴링에 다시 와요).
        #
        # ⚠️ `byte_budget_hit` 은 이 판정에 **넣지 않아요.** 예산으로 멈춘 자리는 위에서
        # 이미 밀리초 경계예요 — 여기 넣으면 완결된 마지막 그룹을 괜히 물러내고, 물러낸
        # 결과가 0 이 되면 `return keep or kept` 폴백이 «담은 것 전부» 를 돌려주면서 커서가
        # 그 밀리초를 통과해요(= 안 담은 같은 밀리초 이벤트가 영구 유실). 소비자에게는
        # `more_available` 로 그대로 알려요.
        tail_may_continue = len(lines) > limit or token is not None
        more_available = tail_may_continue or byte_budget_hit
        keep = self._cut_on_a_millisecond_boundary(
            timestamps, limit, tail_may_continue)
        kept_lines, kept_ts = lines[:keep], timestamps[:keep]
        kept_ids = event_ids[:keep]
        kept_streams = streams[:keep]
        # ⭐ 돌려주는 줄들만으로 최댓값을 내요 — 잘려나간 이벤트를 세면 증분 tail 이 그 줄을
        #    지나쳐요(IH-187).
        seen = [ts for ts in kept_ts if isinstance(ts, int)]
        return {"log_status": "ok" if kept_lines else "empty",
                "lines": kept_lines, "timestamps": kept_ts,
                "event_ids": kept_ids, "stream_names": kept_streams,
                "more_available": more_available, "reason": "",
                "last_ts": max(seen) if seen else None}

    @staticmethod
    def _cut_on_a_millisecond_boundary(timestamps: list[int | None], limit: int,
                                       more_available: bool) -> int:
        """`limit`까지 자르되, **같은 밀리초를 가르지 않는** 개수를 돌려줘요 (IH-187).

        증분 tail 의 다음 시작점은 `last_ts + 1` 이에요. 시각 `T` 인 이벤트 다섯 건의
        가운데서 자르면 남은 세 건은 다음 창(`T+1` 부터)에 안 잡혀 **영구히** 사라져요.

        `more_available` 이 핵심이에요. CloudWatch 는 한 페이지에 정확히 `limit` 건까지
        주므로, 「우리가 상한을 넘겨 읽었나」로는 부족해요 — **다음 페이지에 그 밀리초가
        이어질 수** 있어요. 남은 데이터가 있으면 마지막 밀리초 그룹을 통째로 물러요. 그
        이벤트들은 커서가 그 시각 아래에 머물러서 다음 폴링에 다시 와요(중복은 소비자가
        `eventId` 로 걸러요).

        ⚠️ 되떨어지는 경우 하나: 남긴 것 **전부가 같은 밀리초** 면 완결된 경계가 없어요.
        그때는 그냥 `limit` 을 돌려줘요 — 안 그러면 0건이 되고 커서가 멈춰서 같은 구간을
        영원히 다시 읽어요. 한 밀리초에 `limit` 건(런타임 로그는 1,000건)이 찍혀야 하는
        조건이라, 교착보다 이쪽이 안전해요.
        """
        kept = min(len(timestamps), limit)
        if kept == 0 or not more_available:
            return kept
        boundary = timestamps[kept - 1]
        if boundary is None:
            return kept
        # 상한 **밖** 을 볼 수 있으면 먼저 확인해요 — 그룹이 안 이어지면 물러날 필요가 없어요.
        if len(timestamps) > kept and timestamps[kept] != boundary:
            return kept
        keep = kept - 1
        while keep > 0 and timestamps[keep - 1] == boundary:
            keep -= 1
        return keep or kept       # 전부 같은 밀리초면 멈추지 않는 쪽을 골라요
