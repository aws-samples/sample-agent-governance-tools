import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import IntlMessageFormat from "intl-messageformat";
import { registryStatusLabel, areaLabel, tierLabel } from "../lib/governance.ts";
import { localizeLegacyApprovalDetail } from "../lib/legacyApprovalDetail.ts";
import { gatewayDiagnostic } from "../lib/gatewayDiagnostic.ts";
import { scanApplicabilityPresentation, scanRunAvailability } from "../lib/assetDetailPresentation.ts";
import { targetText, subjectText } from "../lib/grantPresentation.ts";

function translator(locale: "en" | "ko", namespace: string) {
  const data = JSON.parse(readFileSync(new URL(`../../messages/${locale}/${namespace}.json`, import.meta.url), "utf8"));
  const read = (key: string) => key.split(".").reduce((value, part) => value?.[part], data);
  const t = (key: string, values?: Record<string, string | number>) => {
    const message = read(key);
    assert.equal(typeof message, "string", `Missing translation: ${namespace}.${key}`);
    return String(new IntlMessageFormat(message, locale).format(values));
  };
  return Object.assign(t, { has: (key: string) => typeof read(key) === "string" });
}

test("inventory and scanner labels use the selected language", () => {
  const en = translator("en", "governance");
  const ko = translator("ko", "governance");
  assert.equal(registryStatusLabel("APPROVED", en), "Approved");
  assert.equal(registryStatusLabel("REJECTED", en), "Rejected");
  assert.equal(registryStatusLabel("APPROVED", ko), "승인");
  for (const text of [areaLabel("secret", en), areaLabel("sast", en), tierLabel("minimal", en)]) assert.doesNotMatch(text, /[가-힣]/);
  assert.equal(registryStatusLabel("FUTURE_STATUS", en), "FUTURE_STATUS");
});

test("legacy approval detail translates the exact template without rewriting evidence", () => {
  const detail = "필수 게이트가 미통과라 자동 반려됐어요 — Semgrep + Bandit.";
  assert.equal(localizeLegacyApprovalDetail(detail, translator("en", "messageCodes")), "Auto-rejected — required gates not passed: Semgrep + Bandit.");
  assert.equal(localizeLegacyApprovalDetail(detail, translator("ko", "messageCodes")), detail);
  const unknown = "관리자가 입력한 임의 사유";
  assert.equal(localizeLegacyApprovalDetail(unknown, translator("en", "messageCodes")), unknown);
});

test("Gateway diagnostics preserve the gateway and AWS exception while translating system text", () => {
  const input = "agora-test: Gateway Target 을 읽지 못해 낡음 판정을 못 했어요: AccessDeniedException: denied";
  const en = gatewayDiagnostic(input, translator("en", "adminGatewayPolicies"));
  assert.doesNotMatch(en, /[가-힣]/);
  assert.match(en, /^agora-test: .*AccessDeniedException: denied$/);
  assert.equal(gatewayDiagnostic(input, translator("ko", "adminGatewayPolicies")), input);
});

test("scan applicability stays unknown or disabled after translating its explanation", () => {
  const en = translator("en", "adminQueue");
  const unknown = { state: "unknown" as const, reason: "소스 출처를 관측하지 못해 스캔 적용 여부를 확인할 수 없음" };
  assert.equal(scanApplicabilityPresentation(unknown, en)?.state, "unknown");
  assert.doesNotMatch(scanApplicabilityPresentation(unknown, en)!.label, /[가-힣]/);
  assert.equal(scanRunAvailability(unknown, en).enabled, true);
  const na = { state: "not_applicable" as const, reason: "Initializr 배포 — 소스 스캔 대상 아님" };
  assert.equal(scanRunAvailability(na, en).enabled, false);
  assert.equal(scanRunAvailability(na, en).reason, "Initializr deployment — source scan not applicable");
  assert.equal(scanApplicabilityPresentation({ state: "applicable", reason: "" }, en), null);
});

test("user grant presentation translates missing and legacy states without translating asset names", () => {
  const en = translator("en", "authorization");
  const target = { kind: "tool" as const, label: "원본", note: "원본", title: "id", nameStatus: "named" as const, assetId: "asset-1", mcpLabel: "사용자 자산", toolLabel: "read" };
  const grant = { asset_id: "asset-1", operation_id: "read" };
  // These helpers only read the two key fields; the remaining API fields cannot affect display.
  const displayed = targetText(en, grant as Parameters<typeof targetText>[1], target);
  assert.match(displayed.label, /사용자 자산/);
  assert.doesNotMatch(displayed.note, /[가-힣]/);
  assert.equal(subjectText(en, { kind: "unrecorded", label: "주체 미기록", detail: "", title: "" }).label, "Subject not recorded");
});
