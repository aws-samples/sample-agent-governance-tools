import type { AssetType } from "@/lib/api";

export type Mode =
  | "source"
  | "reference"
  | "agent-domain"
  | "agent-json"
  | "deploy"
  | "agent-deploy";

/**
 * 위저드 선택지.
 *
 * `label`·`badge`·`desc` 는 화면 문구라 이 순수 모듈에서 `t()` 를 부를 수 없어요
 * (`src/i18n/AGENTS.md` 규칙 3). 그래서 문구 대신 **메시지 키**를 담고, 렌더 지점인
 * `StepOne`·`page` 가 `t(choice.labelKey)` 로 풀어요. `key`·`mode`·`assetType`·
 * `requiredFile` 은 데이터라 로케일과 무관하게 그대로예요.
 */
export type WizardChoice = {
  key: string;
  mode: Mode;
  assetType: AssetType;
  requiredFile: string;
  labelKey: string;
  badgeKey: string;
  descKey: string;
};

export type FileRow = { id: string; path: string; content: string };

export type PublishForm = {
  name: string;
  description: string;
  version: string;
  category: string;
  owner_team: string;

  tags: string;
  changelog: string;
};

export const CHOICES: WizardChoice[] = [
  {
    key: "skill",
    mode: "source",
    assetType: "skill",
    requiredFile: "SKILL.md",
    labelKey: "choice.skill.label",
    badgeKey: "choice.skill.badge",
    descKey: "choice.skill.desc",
  },
  {
    key: "mcp-deploy",
    mode: "deploy",
    assetType: "mcp",
    requiredFile: "",
    labelKey: "choice.mcpDeploy.label",
    badgeKey: "choice.mcpDeploy.badge",
    descKey: "choice.mcpDeploy.desc",
  },
  {
    key: "agent-deploy",
    mode: "agent-deploy",
    assetType: "agent",
    requiredFile: "agent-card.json",
    labelKey: "choice.agentDeploy.label",
    badgeKey: "choice.agentDeploy.badge",
    descKey: "choice.agentDeploy.desc",
  },
];

export function newRow(path = "", content = ""): FileRow {
  return {
    id:
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `row-${Math.random().toString(36).slice(2)}`,
    path,
    content,
  };
}

export function parseFrontmatter(md: string): {
  name?: string;
  description?: string;
  version?: string;
  changelog?: string;
} {
  const match = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const values: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const keyValue = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (keyValue) {
      values[keyValue[1].toLowerCase()] = keyValue[2]
        .trim()
        .replace(/^["']|["']$/g, "");
    }
  }
  return {
    name: values.name,
    description: values.description,
    version: values.version,
    changelog: values.changelog ?? values.changes,
  };
}

/**
 * 안전하지 않은 파일 경로의 사유를 **메시지 키**로 돌려줘요. 문제가 없으면 `null`.
 *
 * 문구가 아니라 키인 이유는 위 `WizardChoice` 주석과 같아요 — 순수 모듈이라 `t()` 를
 * 부를 수 없어요. 호출부는 `=== null` 로 통과 여부를 보고, 보여줄 때만
 * `t(key)` 로 풀어요.
 */
export function unsafePathReasonKey(path: string): string | null {
  if (!path.trim()) return "path.emptyName";
  if (path.startsWith("/")) return "path.leadingSlash";
  if (path.includes("..")) return "path.parentTraversal";
  if (path.includes("\\")) return "path.backslash";
  return null;
}
