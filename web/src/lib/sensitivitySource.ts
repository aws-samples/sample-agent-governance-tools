import type {
  SensitivitySource as LedgerSensitivitySource,
} from "./api/mcpToolDrift";

export type SensitivitySource =
  | ""
  | LedgerSensitivitySource;

export type SensitivityObservationStatus = "observed" | "unknown";

const SOURCE_UNKNOWN = "disclosure.source.unknown";

/**
 * 실제 drift 원장이 기록한 태그 출처를 사람이 읽는 공시로 바꿔요.
 *
 * `status=unknown`은 원장을 못 읽은 상태이고, `source=unknown`은 원장은 읽었지만
 * legacy 행에 출처 기록이 없는 상태예요. 둘 다 추정으로 메우지 않지만 데이터 상태는
 * API에서 서로 다르게 보존해요.
 *
 * ⚠️ 순수 모듈이라 `t()` 를 부를 수 없어요(훅도 async 도 불가). 그래서 문구가 아니라
 * `adminTools` namespace 의 **메시지 키**를 돌려주고, 렌더 지점(`SensitivityDisclosure`)이
 * 풀어내요 (`src/i18n/AGENTS.md` §3).
 */
export function sensitivitySourceMessageKey(
  sensitivity: string | undefined,
  source: SensitivitySource | undefined,
  status: SensitivityObservationStatus | undefined,
): string | null {
  if (status !== "observed") return SOURCE_UNKNOWN;
  if (!sensitivity?.trim()) return null;

  switch (source) {
    case "descriptor":
      return "disclosure.source.descriptor";
    case "name_guess":
      return "disclosure.source.nameGuess";
    case "auto":
      return "disclosure.source.auto";
    case "admin":
      return "disclosure.source.admin";
    case "unknown":
    case "":
    case undefined:
      return SOURCE_UNKNOWN;
  }
}
