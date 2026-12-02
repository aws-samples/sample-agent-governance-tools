import koreanMessages from "../../messages/ko/messageCodes.json" with { type: "json" };
type MessageCodeTranslator = {
  (key: string, values?: Record<string, string>): string;
  has: (key: string) => boolean;
};

// Older approval ledger entries contain rendered Korean system messages, not codes.
// Match only the known templates, preserving their parameters and unknown evidence.
// Do not apply this adapter to user notes or scanner findings.
const keys = [
  "gate_rejected_required_failed", "gate_none_applicable",
  "approval_block_reason_unparseable", "approval_block_unreadable",
  "approval_block_responsibility_unobservable", "approval_block_status_transition_failed",
] as const;

const patterns = keys.map((key) => {
  const template = koreanMessages.governance[key];
  const parameters: string[] = [];
  let pattern = "";
  let cursor = 0;
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const match of template.matchAll(/\{([a-z_]+)\}/g)) {
    pattern += escape(template.slice(cursor, match.index)) + "([\\s\\S]*?)";
    parameters.push(match[1]);
    cursor = match.index! + match[0].length;
  }
  pattern += escape(template.slice(cursor));
  return { key: `governance.${key}`, pattern: new RegExp(`^${pattern}$`), parameters };
});

export function localizeLegacyApprovalDetail(detail: string, t: MessageCodeTranslator): string {
  for (const { key, pattern, parameters } of patterns) {
    const match = pattern.exec(detail);
    if (match && t.has(key)) {
      return t(key, Object.fromEntries(parameters.map((name, i) => [name, match[i + 1]])));
    }
  }
  return detail;
}
