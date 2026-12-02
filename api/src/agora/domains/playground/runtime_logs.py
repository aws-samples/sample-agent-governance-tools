"""배포 agent의 CloudWatch 런타임 로그 조회 — Playground 로그 패널 백엔드.

왜 필요한가: Agora엔 배포된 agent의 로그를 보는 경로가 없어서, 도구가 안 붙어도
사용자가 원인을 알 수 없었어요(2026-07-27 실사용에서 드러남 — 진단이 CLI 수동
작업이었어요). Playground에서 바로 `Tool #N` 호출·토큰 경고·에러를 보게 해요.

페이지네이션 루프는 공용 CloudWatch 로그 리더(shared/cloudwatch_logs.py)의
fetch_group을 재사용해요 — 첫 페이지만 읽으면 empty로 오판하는 함정이 같아요.
"""
from __future__ import annotations

import time
from datetime import datetime, timedelta, timezone

from ...shared.cloudwatch_logs import CloudWatchLogReader, StreamNames


def runtime_id_from_arn(runtime_arn: str) -> str:
    """runtimeArn → runtime_id. 관례는 catalog/router.py의 재배포 경로와 동일해요."""
    return (runtime_arn or "").rsplit("/", 1)[-1] if runtime_arn else ""


def log_group_for_runtime(runtime_id: str) -> str:
    """AgentCore Runtime 로그그룹 규약(실측 2026-07-27)."""
    return f"/aws/bedrock-agentcore/runtimes/{runtime_id}-DEFAULT"


# 세션 줄이 담기는 스트림 이름 규약 — 실측 2026-09-07 (26/26 스트림 일치):
#   `YYYY/MM/DD/[runtime-logs-<runtime_session_id>]<uuid>`
# ⚠️ AWS 가 정한 이름이고 문서로 확인한 계약이 아니에요. 규칙이 바뀌면 상관이 끊기므로
#    «못 찾았다» 를 부재로 접지 않고 사유로 남겨요.
def session_stream_prefixes(session_id: str, *, now_ms: int) -> list[str]:
    """세션 스트림을 찾을 접두어들 — **now 를 기준으로 뒤로** 만들어요.

    스트림 이름이 날짜로 시작하니 `logStreamNamePrefix` 는 날짜를 요구해요. 세션이 UTC
    자정을 넘기면 날짜가 갈릴 수 있어서 어제치도 함께 물어요.

    ⚠️ **`since_ms`(커서)를 기준으로 삼으면 안 돼요** (codex 리뷰 2026-09-07). 그렇게
    하면 두 가지가 조용히 깨져요.

    1. 커서는 `now - 15초` 까지 전진하니, **자정 15초 뒤부터 전날 접두어가 목록에서
       빠져요** — 자정(= 09:00 KST)을 걸친 대화가 그 뒤로 영구히 `empty` 예요.
    2. 창이 넓으면(`since_ms=0` 등) 오래된 쪽부터 날짜를 세서 **가장 최근 날짜가 잘려요** —
       `1970/01/01..03` 접두어를 묻고 오늘 스트림을 못 찾아요. 줄이 0건이면 커서도 안
       움직이니 **자력 복구가 없는 교착**이에요.

    그래서 앵커는 항상 `now` 이고, 뒤로 `_MAX_SESSION_DAYS` 일치를 덮어요.
    """
    if not session_id:
        return []
    today = datetime.fromtimestamp(max(0, now_ms) / 1000, tz=timezone.utc).date()
    return [
        f"{(today - timedelta(days=offset)).strftime('%Y/%m/%d')}/"
        f"[runtime-logs-{session_id}]"
        for offset in range(_MAX_SESSION_DAYS)
    ]


# 세션 스트림을 찾을 때 거슬러 볼 UTC 날짜 수(오늘 + 어제). 대화 세션이 며칠씩 살지
# 않고, 늘리면 폴링마다 describe 왕복이 그만큼 늘어요.
_MAX_SESSION_DAYS = 2

# 세션 → 스트림 이름 캐시 수명. 스트림 이름은 세션이 사는 동안 거의 안 바뀌는데
# `DescribeLogStreams` 는 계정 단위 저쿼터 API(기본 5 TPS)예요. 4초 폴링 × 동시 탭이
# 겹치면 여기가 먼저 throttle 이 나서, 조회 결과를 짧게 재사용해요.
_STREAM_CACHE_TTL_MS = 60 * 1000


def _empty_response(status: str, next_since_ms: int, reason: str, *,
                    session_scoped: bool = False) -> dict:
    """줄이 없는 응답 — 조기 반환도 정상 응답과 **같은 키 집합** 이어야 해요.

    예전 `not_deployed` 조기 반환이 `timestamps`·`event_ids` 를 빼서 모양이 비대칭이었고,
    소비자가 옵셔널로 견디는 데 의존했어요. 사유는 반드시 실어요 — 「줄이 없다」와 「못
    읽었다」를 화면이 갈라야 해요(ADR-0037 §4).

    `session_scoped` 를 인자로 받아요 — 하드코딩하면 「세션으로 좁혔는데 못 찾음」 응답이
    「안 좁혔다」고 거짓을 말해요(codex 리뷰 2026-09-07).
    """
    return {"log_status": status, "lines": [], "timestamps": [], "event_ids": [],
            "next_since_ms": next_since_ms, "reason": reason,
            "more_available": False, "session_scoped": session_scoped,
            "shared_stream_lines_dropped": 0}


def not_deployed_response(next_since_ms: int) -> dict:
    """배포 전 agent 의 로그 응답. 라우트가 자기 손으로 dict 를 짜지 않게 여기 둬요."""
    return _empty_response("not_deployed", next_since_ms, "not_deployed")


class AgentRuntimeLogReader:
    """배포된 agent 컨테이너 로그를 읽어요.

    리전은 deploy_region이어야 해요 — 스캔 로그 리더는 scan_region을 쓰는데
    AgentCore Runtime은 deploy_region에 배포돼요(기본값이 같아 우연히 일치할 뿐).
    """

    # 첫 조회 되돌아보기 구간(30분). 전체를 훑으면 오래된 이벤트 때문에 느려요.
    LOOKBACK_MS = 30 * 60 * 1000

    # AgentCore 헬스체크(GET /ping)는 초 단위로 찍혀서 화면을 도배해요 — 정작 중요한
    # Tool 호출·경고가 밀려나서 기본으로 걸러요(include_health=True로 볼 수 있어요).
    _NOISE = ('"GET /ping HTTP', "GET /ping HTTP/1.1")

    # CloudWatch 도착 여유 (IH-187). 커서를 이만큼 뒤에 붙잡아 둬요.
    #
    # 왜 필요한가: 한 컨테이너의 줄이 **같은 순서로 도착하지 않아요.** 실측 2026-09-07
    # (`cs_assistant-0k6tSH9WaA-DEFAULT`, `ingestionTime - timestamp`) — `Tool #N` 은
    # `print()` 라 1.1초, logging 줄(`strands.event_loop.streaming`)은 3.1초·4.7초예요.
    # 커서를 `last_ts + 1` 로 올리면 «나중에 찍혔지만 먼저 도착한» TOOL 줄이 커서를
    # 끌어올려서, 그보다 앞선 시각의 MODEL 줄이 다음 조회 창 밖으로 밀려 **영구히**
    # 안 보여요. 화면 `model 호출` 이 늘 `0` 이던 이유가 이거예요.
    #
    # 15초는 실측 최대 지연(4.7초)의 3배예요. 대가는 **재전송** — 최근 15초 구간을 매
    # 폴링마다 다시 읽어요. 그래서 소비자가 중복을 걸러야 해요
    # (`web/src/components/playground/useRuntimeLogs.ts` 의 본 줄 집합).
    INGESTION_GRACE_MS = 15 * 1000

    # 응답 바이트 예산 (IH-186). 이벤트 «개수» 만 묶으면 한 줄이 수십 KB 인 스트림에서
    # 응답이 MB 단위로 터져요 — 실측 2026-09-07: 이 리더 한 호출이 3,226,404 bytes 를
    # 돌려줬고 그중 3,114,153 bytes 가 아래 `_SHARED_STREAMS` 의 OTLP JSON 이었어요.
    MAX_RESPONSE_BYTES = 256 * 1024

    # 이 경로가 «보낼 수 있는» 스트림 이름의 형태 — 세션 스트림만이에요.
    #
    # ⚠️ **allowlist 예요, denylist 가 아니에요** (codex 리뷰 2026-09-07). 처음엔 알려진
    # 공용 스트림 이름 두 개(`otel-rt-logs`·`spans`)를 거르는 denylist 였는데, 그 전제가
    # 이미 거짓이었어요 — 라이브 로그그룹 40개 표본에서 목록 밖 비세션 스트림 2개
    # (`mo14-negative-control`·`mo14-positive-control`)를 찾았어요. AgentCore 가 관측
    # 스트림을 하나 더 붙이거나 이름을 바꾸면 그 줄이 조용히 통과하는 방향이에요.
    #
    # 세션 스트림 이름 규약은 `YYYY/MM/DD/[runtime-logs-<session_id>]<uuid>` 라
    # 이 조각으로 «세션 것인가» 를 판정할 수 있어요. 공용 스트림은 날짜 접두어가 없어서
    # 절대 안 걸려요.
    #
    # ⚠️ 지우는 게 아니라 «이 경로에서 안 보내는» 거예요. 원문은 CloudWatch 에 그대로
    #    있고, 어드민 감사 경로가 마스킹·열람기록을 갖춘 자기 리더로 읽어요(IH-184 ⑵).
    _SESSION_STREAM_MARKER = "[runtime-logs-"

    def __init__(self, *, region: str, client=None, now_ms=None) -> None:
        self._region = region
        self._client = client
        self._now_ms = now_ms or (lambda: int(time.time() * 1000))
        # (log_group, session_id) → (관측 시각, 스트림 이름들). `_STREAM_CACHE_TTL_MS` 참조.
        self._stream_cache: dict[tuple[str, str], tuple[int, tuple[str, ...]]] = {}

    def fetch(self, runtime_id: str, *, limit: int = 200,
              since_ms: int | None = None, include_health: bool = False,
              session_id: str = "") -> dict:
        """로그 라인을 읽어요.

        반환: {"log_status": ok|empty|unavailable, "lines": [...],
               "timestamps": [...], "event_ids": [...], "next_since_ms": int} —
        next_since_ms를 다음 폴링에 넘기면 새로 생긴 줄만 받아요(증분 tail).

        `timestamps`·`event_ids`는 `lines`와 같은 길이·순서예요(IH-187). 소비자가 중복을
        걸러야 하는데(`_next_cursor` 참조) 줄 문자열만으로는 «같은 문자열의 새 이벤트»와
        «재전송»을 못 가려요. 판정 키는 CloudWatch `eventId`(이벤트의 진짜 신원)이고,
        시각은 그게 없을 때의 차선이에요 — 시각+본문은 같은 밀리초의 동일 문자열 두 건을
        못 가려요(codex 리뷰 2026-09-07).

        `limit`은 **읽기 목표치**예요. 필터 뒤 남은 줄은 잘라내지 «않아요» — 잘라내면
        커서가 안 보낸 줄을 지나쳐 그 줄이 영구히 유실돼요(codex 리뷰 2026-09-07,
        IH-187). 읽는 양은 `raw_limit`(최대 1,000 이벤트)에서 이미 묶여 있어요.

        include_health=False(기본)면 헬스체크 핑을 걸러요. 안 걸르면 초 단위 핑이
        화면을 덮어 Tool 호출·경고가 안 보여요(실측: 40줄 중 대부분이 /ping).

        `session_id`를 주면 **그 세션의 스트림만** 읽어요(IH-186). 안 주면 그룹 전체를
        읽되 공용 스트림 줄을 응답에서 걷어내요 — 둘 다 남의 세션·OTLP 원문이 이 경로로
        나가지 않게 하는 장치이고, 세션을 주는 쪽이 격리가 확실해요(실측: 그룹 조회
        1,981건 중 1,060건이 남의 세션 또는 공용 스트림).
        """
        if not runtime_id:
            return _empty_response("unavailable", since_ms or 0, "runtime_missing")
        start = since_ms if since_ms is not None else self._now_ms() - self.LOOKBACK_MS
        # 스캔 리더와 페이지네이션 규약을 공유해요(로그그룹만 다름).
        # stage는 스캔 도구 로그그룹명 파생에만 쓰여서 여기선 의미가 없어요(fetch_group은 안 씀).
        reader = CloudWatchLogReader(region=self._region, stage="", client=self._client)
        log_group = log_group_for_runtime(runtime_id)
        stream_names: list[str] | None = None
        if session_id:
            scope = self._session_streams(reader, log_group, session_id)
            if not scope.ok:
                # 스트림 조회 자체가 실패했어요 — «없다» 가 아니라 «못 물어봤다» 예요.
                # 사유는 `fetch_group` 과 같은 어휘라 권한 문제·throttle 을 갈라요.
                return _empty_response(
                    "unavailable", since_ms or start,
                    f"session_stream_{scope.reason}", session_scoped=True)
            if not scope.complete:
                # 잘린 목록으로 읽으면 빠진 스트림의 줄이 안 나오는데 커서는 전진해요 —
                # 조용한 유실이라 읽지 않아요.
                return _empty_response(
                    "unavailable", since_ms or start,
                    "session_stream_scope_truncated", session_scoped=True)
            stream_names = list(scope.names)
            if not stream_names:
                # 아직 이 세션 줄이 없거나 스트림 이름 규약이 바뀌었어요. 그룹 전체로
                # 되떨어지지 «않아요» — 되떨어지면 남의 세션 줄을 이 세션 것으로 붙여요.
                return _empty_response(
                    "empty", self._next_cursor(start, None),
                    "session_stream_not_found", session_scoped=True)
        # 노이즈를 거를 땐 더 넉넉히 읽어요 — 핑이 대부분이면 걸러낸 뒤 남는 게 없어요.
        raw_limit = limit if include_health else min(limit * 5, 1000)
        out = reader.fetch_group(
            log_group, start_time=start, limit=raw_limit,
            stream_names=stream_names, max_bytes=self.MAX_RESPONSE_BYTES)
        # 줄·시각·이벤트 id·출처 스트림을 **한 짝으로** 걸러요 — 인덱스가 어긋나면 중복
        # 판정 키가 다른 줄의 신원을 물어요.
        rows = self._aligned_rows(out)
        # ⭐ 세션 것이 아닌 줄은 이 경로로 내보내지 않아요 — 노이즈 필터 **앞** 에서 세요.
        #    뒤에서 세면 공용 스트림의 `/ping` 줄이 먼저 빠져 공시 숫자가 과소집계돼요.
        allowed = [row for row in rows if self._is_session_stream(row[3], stream_names)]
        dropped_foreign = len(rows) - len(allowed)
        # 스코프 없이 부를 때 출처를 못 읽은 줄은 fail-closed 로 빠져요. 그건 「활동이
        # 없다」가 아니라 「이 줄이 누구 것인지 몰라 안 보낸다」라서 사유로 밝혀요.
        origin_unobserved = (
            stream_names is None
            and any(row[3] is None for row in rows)
        )
        rows = allowed
        if not include_health:
            rows = [row for row in rows
                    if not any(n in row[0] for n in self._NOISE)]
        lines = [ln for ln, _, _, _ in rows]
        timestamps = [ts for _, ts, _, _ in rows]
        event_ids = [eid for _, _, eid, _ in rows]
        # ⭐ 커서는 `out["last_ts"]` 를 써요 — 이건 `fetch_group` 이 **돌려준 줄들** 의
        #    최댓값이라(IH-187 로 그렇게 바꿨어요) 안 보낸 줄을 지나치지 않아요. 걸러낸
        #    핑도 커서를 전진시켜야 해요 — 핑만 있는 구간에서 커서가 멈추면 같은 구간을
        #    영원히 다시 읽어요. 그래서 필터 **전** 의 최댓값이 맞아요.
        return {
            # 핑만 있고 실질 로그가 없으면 empty로 알려줘요(사용자에겐 빈 화면이니까).
            "log_status": "ok" if lines else ("empty" if out["log_status"] == "ok"
                                              else out["log_status"]),
            "lines": lines,
            "timestamps": timestamps,
            "event_ids": event_ids,
            "next_since_ms": self._next_cursor(start, out.get("last_ts")),
            # 왜 화면이 「전부」를 주장할 수 없는지 — 소비자가 라벨로 밝힐 근거예요.
            "reason": str(out.get("reason") or "")
            or ("stream_origin_unobserved" if origin_unobserved else ""),
            "more_available": bool(out.get("more_available")),
            "session_scoped": stream_names is not None,
            "shared_stream_lines_dropped": dropped_foreign,
        }

    def _session_streams(self, reader: CloudWatchLogReader, log_group: str,
                         session_id: str) -> StreamNames:
        """세션 스트림 이름을 찾아요 — 캐시가 있으면 재사용해요.

        `DescribeLogStreams` 는 계정 단위 저쿼터 API(기본 5 TPS)인데 폴링이 4초예요.
        스트림 이름은 세션이 사는 동안 거의 안 바뀌니 `_STREAM_CACHE_TTL_MS` 동안
        재사용해요 — 캐시가 없으면 동시 탭 몇 개로 throttle 이 나고, 그 throttle 이
        곧 빈 화면이에요.

        ⚠️ **실패·부분 결과는 캐시하지 않아요.** 캐시하면 한 번의 throttle 이 TTL 동안
        굳어요.
        """
        cache_key = (log_group, session_id)
        cached = self._stream_cache.get(cache_key)
        now = self._now_ms()
        if cached is not None and now - cached[0] < _STREAM_CACHE_TTL_MS:
            return StreamNames(names=cached[1])
        found: list[str] = []
        for prefix in session_stream_prefixes(session_id, now_ms=now):
            observed = reader.describe_stream_names(log_group, prefix=prefix)
            if not observed.ok:
                return observed
            if not observed.complete:
                return observed
            found.extend(observed.names)
        names = tuple(found)
        if names:
            # 빈 결과는 캐시하지 않아요 — 세션의 첫 줄이 아직 안 찍힌 흔한 상태라,
            # 캐시하면 대화 시작 직후 1분간 로그가 안 보여요.
            self._stream_cache[cache_key] = (now, names)
        return StreamNames(names=names)

    @classmethod
    def _is_session_stream(cls, stream: str | None,
                           scoped_to: list[str] | None) -> bool:
        """이 줄을 이 경로로 보낼 수 있나 — **allowlist** 판정이에요.

        - 세션 스코프를 걸었으면 «요청한 스트림 집합에 정확히 속하는가» 예요. CloudWatch
          가 이미 걸러 줬으니 출처 미관측(`None`)도 통과시켜요 — 스코프가 격리를
          보장하고, 여기서 버리면 컬럼이 어긋난 응답에서 모든 줄이 사라져요.
        - 스코프가 없으면 «세션 스트림 이름 형태인가» 예요. 출처를 못 읽은 줄은
          **통과시키지 않아요** — 그 줄이 공용 스트림 것이 아니라고 말할 근거가 없고,
          공용 스트림에는 도구 인자·결과 원문이 있어요(fail-closed).
        """
        if scoped_to is not None:
            return stream is None or stream in scoped_to
        return isinstance(stream, str) and cls._SESSION_STREAM_MARKER in stream

    @staticmethod
    def _aligned_rows(
        out: dict,
    ) -> list[tuple[str, int | None, str | None, str | None]]:
        """`lines`·`timestamps`·`event_ids`·`stream_names` 를 길이가 맞는 행으로 묶어요.

        길이가 어긋나면 **그 컬럼만 통째로 버려요**(`None` 채움). 짧은 쪽에 맞춰 zip 하면
        뒤쪽 줄이 사라지고, 남는 쪽에 맞추면 남의 시각·신원을 물어요 — 둘 다 조용히
        틀려요.
        """
        lines = out.get("lines") or []
        ts = out.get("timestamps") or []
        ids = out.get("event_ids") or []
        streams = out.get("stream_names") or []
        if len(ts) != len(lines):
            ts = [None] * len(lines)
        if len(ids) != len(lines):
            ids = [None] * len(lines)
        if len(streams) != len(lines):
            streams = [None] * len(lines)
        return [(lines[i], ts[i], ids[i], streams[i]) for i in range(len(lines))]

    def _next_cursor(self, start: int, last_ts: object) -> int:
        """다음 조회 시작점. **도착 여유를 넘어서 전진하지 않아요** (IH-187).

        옛 규약은 `last_ts + 1` 이었어요. 같은 컨테이너의 줄이 도착 순서가 달라서
        (`INGESTION_GRACE_MS` 주석의 실측), 그러면 늦게 도착하는 줄이 영구히 유실돼요.

        세 경계를 지켜요.

        1. `now - GRACE` 를 **넘지 않아요** — 아직 도착 중인 구간을 다시 읽어요.
        2. 여유 구간보다 오래된 줄에서는 **정상 전진해요** — 안 그러면 같은 줄을 무한
           재전송해요.
        3. `start` 보다 **뒤로 가지 않아요** — 되감으면 사용자가 지운 줄이 돌아와요.
        """
        advanced = (last_ts + 1) if isinstance(last_ts, int) else start
        safe = self._now_ms() - self.INGESTION_GRACE_MS
        return max(start, min(advanced, safe))
