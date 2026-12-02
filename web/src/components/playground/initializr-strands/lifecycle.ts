export type PromptRequest = {
  id: number;
  revision: number;
  signal: AbortSignal;
};

export class PromptRequestGate {
  private revision = 0;
  private nextId = 0;
  private active: (PromptRequest & { controller: AbortController }) | null = null;
  private disposed = false;

  begin(): PromptRequest {
    this.active?.controller.abort();
    const controller = new AbortController();
    const request = {
      id: ++this.nextId,
      revision: this.revision,
      signal: controller.signal,
      controller,
    };
    this.active = request;
    return request;
  }

  invalidate(): void {
    this.revision += 1;
    this.active?.controller.abort();
  }

  canApply(request: PromptRequest): boolean {
    return !this.disposed
      && this.active?.id === request.id
      && request.revision === this.revision
      && !request.signal.aborted;
  }

  finish(request: PromptRequest): boolean {
    if (this.active?.id !== request.id) return false;
    this.active = null;
    return !this.disposed;
  }

  dispose(): void {
    this.disposed = true;
    this.invalidate();
    this.active = null;
  }

  /** dispose() 이후 같은 인스턴스를 다시 쓸 수 있게 되살려요.
   *
   * React Strict Mode(dev)는 effect를 mount→cleanup→mount로 돌려서 cleanup의
   * dispose()가 gate를 닫아버려요. 컴포넌트는 ref가 null일 때만 gate를 만들기
   * 때문에 remount 후에도 같은 인스턴스가 남고, disposed가 true로 굳어요. 그러면
   * canApply()가 항상 false라 **생성된 system prompt가 조용히 버려지고**,
   * finish()도 false라 스피너가 영구히 걸려요(실측 2026-08-21: 서버는 14초 만에
   * 200을 반환했는데 화면은 계속 생성 중). mountedRef를 되살리는 것과 같은 짝이에요.
   */
  reset(): void {
    this.active?.controller.abort();
    this.active = null;
    this.disposed = false;
  }
}

export type NameAvailability =
  | "unchecked"
  | "checking"
  | "available"
  | "unavailable"
  | "unknown";

export function nameAvailabilityAfterCheck(
  available: boolean | undefined,
): NameAvailability {
  if (available === undefined) return "unknown";
  return available ? "available" : "unavailable";
}

export function isNameDeployable(state: NameAvailability): boolean {
  return state === "available";
}

/** 배포 단계 목록.
 *
 * ⚠️ `label`(한국어 원문)과 `labelKey`(메시지 키)가 «둘 다» 있어요. 유일한 렌더 지점인
 * `components/catalog/DeployProgressStepper.tsx` 가 아직 `label` 을 읽고 있고 그 파일은 이
 * 마이그레이션 범위 밖이라, `label` 을 지우면 그 화면이 키 이름을 그대로 그려요. 그 화면이
 * i18n 으로 옮겨질 때 `label` 을 지우고 `labelKey` 만 남겨요.
 *
 * 「인가 배선」이었어요 — 「배선」이 관리자·고객에게 안 읽히는 말이라 바꿨어요. 이 라벨은
 * `DeployProgressStepper` 도 같이 써요(문구가 갈라지면 안 되니까 상수 하나예요).
 */
export const DEPLOY_PHASES = [
  { phase: "QUEUED", label: "요청 접수", labelKey: "phase.QUEUED" },
  { phase: "BUILDING", label: "코드 빌드", labelKey: "phase.BUILDING" },
  { phase: "DEPLOYING", label: "Runtime 배포", labelKey: "phase.DEPLOYING" },
  { phase: "PROVISIONING", label: "인가 로직 생성", labelKey: "phase.PROVISIONING" },
  { phase: "VERIFYING", label: "도구 검증", labelKey: "phase.VERIFYING" },
  { phase: "READY", label: "완료", labelKey: "phase.READY" },
] as const;

/** 인가 검증 경고의 «메시지 키» 를 돌려줘요(문구가 아니에요).
 *
 * 순수 모듈이라 `t()` 를 부를 수 없어서 키만 돌려줘요 — `src/i18n/AGENTS.md` §3.
 * `null` 은 「보여줄 경고가 없다」는 뜻이고, 그 계약은 그대로예요. 「미관측」과 「통과」는
 * 다른 사실이라 en 문구에서도 unknown 을 그대로 드러내야 해요(ADR-0111 결정 2).
 */
export function authorizationVerificationLabelKey(report: {
  verdict?: string;
  negative_control_verdict?: "denied" | "allowed" | "unknown";
}): string | null {
  if (
    report.verdict === "unknown_authorization"
    || report.negative_control_verdict === "unknown"
  ) {
    return "verification.denialEvidenceUnobserved";
  }
  // v4 cannot produce "denied"; IH-48 must add trusted evidence before UI copy.
  if (report.negative_control_verdict === "allowed") {
    return "verification.unapprovedToolAllowed";
  }
  return null;
}

export type BuiltinObservationReport = {
  ok?: boolean;
  verdict?: string;
  resources?: Record<string, string>;
  spans?: string;
  metrics?: string;
  reason?: string;
};

/** 내장 도구 관측 상태.
 *
 * `labelKey`·`detailKey` 는 «메시지 키» 예요 — 순수 모듈이라 `t()` 를 부를 수 없어요.
 * `detail` 은 서버가 준 사유 원문이라 번역 대상이 아니고, 비어 있을 때만 렌더 지점에서
 * `t(detailKey, detailValues)` 로 대체 문구를 풀어요.
 */
export type BuiltinObservationStatus = {
  tone: "unknown" | "failed";
  labelKey: string;
  detail: string;
  detailKey: string;
  detailValues?: { count: number };
};

export function builtinObservationStatus(
  report: BuiltinObservationReport | null | undefined,
): BuiltinObservationStatus | null {
  if (!report || report.verdict === "not_applicable") return null;
  if (report.ok === false || report.verdict === "diverged") {
    return {
      tone: "failed",
      labelKey: "builtinObservation.divergedLabel",
      detail: report.reason || "",
      detailKey: "builtinObservation.divergedDetail",
    };
  }
  if (report.verdict === "unknown" || report.spans === "unknown") {
    const resourceCount = Object.keys(report.resources ?? {}).length;
    return {
      tone: "unknown",
      labelKey: "builtinObservation.unknownLabel",
      detail: "",
      detailKey: "builtinObservation.unknownDetail",
      detailValues: { count: resourceCount },
    };
  }
  return null;
}
