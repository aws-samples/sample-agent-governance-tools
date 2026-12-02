export type OwnerDirectoryUser = {
  sub: string;
  name: string;
  email: string;
};

export type OwnerResolution =
  | { state: "loading" }
  | { state: "unknown" }
  | { state: "resolved"; user: OwnerDirectoryUser };

export function isEmailOwnerId(ownerId: string): boolean {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(ownerId.trim());
}

export function ownerPresentation(
  // 순수 모듈이라 훅을 쓸 수 없어 `t` 를 받아요(`src/i18n/AGENTS.md` 규칙 3).
  // `adminQueue` namespace 의 번역기를 넘겨요.
  t: (key: string) => string,
  ownerId: string,
  resolution: OwnerResolution,
): {
  label: string;
  detail: string;
  state: OwnerResolution["state"] | "readable";
} {
  if (isEmailOwnerId(ownerId)) {
    return {
      label: ownerId,
      detail: t("owner.detail.emailOwner"),
      state: "readable",
    };
  }
  if (resolution.state === "resolved") {
    const name = resolution.user.name.trim();
    const email = resolution.user.email.trim();
    return {
      label: name || email || ownerId || "—",
      detail: name && email ? email : ownerId,
      state: "resolved",
    };
  }
  if (resolution.state === "loading") {
    return {
      label: ownerId || "—",
      detail: t("owner.detail.resolving"),
      state: "loading",
    };
  }
  return {
    label: ownerId || "—",
    detail: t("owner.detail.unresolved"),
    state: "unknown",
  };
}

export type ScanApplicability = {
  state: "applicable" | "not_applicable" | "unknown";
  reason: string;
};

type Translate = (key: string) => string;

const REASON_KEYS: Record<string, string> = {
  "Initializr 배포 — 소스 스캔 대상 아님": "scanApplicability.initializr",
  "소스 출처를 관측하지 못해 스캔 적용 여부를 확인할 수 없음": "scanApplicability.sourceUnknown",
  "자산 정보를 관측하지 못해 스캔 적용 여부를 확인할 수 없음": "scanApplicability.assetUnknown",
};

function applicabilityReason(applicability: ScanApplicability, t: Translate): string {
  const key = REASON_KEYS[applicability.reason];
  if (key) return t(key);
  return applicability.reason || t(applicability.state === "not_applicable"
    ? "scanApplicability.notApplicable" : "scanApplicability.unknown");
}

export function scanApplicabilityPresentation(
  applicability: ScanApplicability,
  t: Translate,
): { label: string; state: ScanApplicability["state"] } | null {
  if (applicability.state === "applicable") return null;
  return {
    label: applicabilityReason(applicability, t),
    state: applicability.state,
  };
}

export function scanRunAvailability(
  applicability: ScanApplicability,
  t: Translate,
): { enabled: boolean; reason: string } {
  if (applicability.state === "not_applicable") {
    return {
      enabled: false,
      reason: applicabilityReason(applicability, t),
    };
  }
  return { enabled: true, reason: "" };
}

export function readAccessApprovalNotice(
  report: unknown,
): "review.readAccess.configurationRequired" | "review.readAccess.unknown" | null {
  // Older responses and unrelated assets carry no report. This makes no grant claim.
  if (report === undefined) return null;
  if (!report || typeof report !== "object" || Array.isArray(report)) return "review.readAccess.unknown";
  const { member_grant: status, warnings, assetVersion } = report as Record<string, unknown>;
  if (!Array.isArray(warnings) || warnings.length > 0) return "review.readAccess.unknown";
  if (assetVersion !== undefined && assetVersion !== "written") return "review.readAccess.unknown";
  if (status === "configured" || status === "not_applicable") return null;
  return status === "access_configuration_required"
    ? "review.readAccess.configurationRequired"
    : "review.readAccess.unknown";
}
