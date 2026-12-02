import type { AccessGrant } from "./api/identity";
import { grantMissingKeyFields, type GrantSubjectPresentation, type GrantTargetPresentation } from "./adminGrants.ts";
import { toolGrantGroupLabelKey } from "./toolAccess.ts";

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** 주체 칸의 «번역된» 두 줄. 사람 행은 이름·email·UID 라 옮길 것이 없어요. */
export function subjectText(
  t: Translate,
  subject: GrantSubjectPresentation,
): { label: string; detail: string } {
  if (subject.kind === "group") {
    // `subject.title` 이 그룹 id 예요 — 라벨은 그 id 로 다시 풀어요.
    const key = toolGrantGroupLabelKey(subject.title);
    return {
      label: t("grants.subject.group", {
        label: key ? t(key) : subject.title,
        id: subject.title,
      }),
      detail: t("grants.subject.groupScope"),
    };
  }
  if (subject.kind === "unrecorded") {
    return {
      label: t("grants.subject.unrecorded"),
      detail: t("grants.subject.unrecordedDetail"),
    };
  }
  return { label: subject.label, detail: subject.detail };
}

/** 대상 칸의 «번역된» 라벨과 보조 문구. */
export function targetText(
  t: Translate,
  grant: AccessGrant,
  target: GrantTargetPresentation,
): { label: string; note: string } {
  if (target.kind === "legacy") {
    return {
      label: t("grants.legacyRowBadge"),
      note: t("grants.target.legacyNote", {
        missing: grantMissingKeyFields(grant).join("·"),
      }),
    };
  }
  return {
    label: t("grants.target.label", {
      mcp: target.mcpLabel,
      tool: target.toolLabel,
    }),
    note:
      target.nameStatus === "named"
        ? t("grants.target.assetIdNote", { assetId: target.assetId })
        : target.nameStatus === "unnamed"
          ? t("grants.target.unnamedNote")
          : target.nameStatus === "not_requested"
            ? t("grants.target.notRequestedNote")
            : t("grants.target.unobservedNote"),
  };
}

