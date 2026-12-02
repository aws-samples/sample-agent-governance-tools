// Compatibility with diagnostics emitted by existing deployments. Only the
// system-owned prefixes are translated; AWS error details and names stay intact.
const prefixes = [
  ["Gateway 목록을 읽지 못했어요: ", "gatewayList"],
  ["get_gateway 실패: ", "gatewayRead"],
  ["Gateway Target 을 읽지 못해 낡음 판정을 못 했어요: ", "targetsRead"],
  ["정책 목록을 읽지 못했어요: ", "policiesRead"],
] as const;

export function gatewayDiagnostic(message: string, t: (key: string) => string): string {
  if (message === "policy engine 이 붙어 있지 않아요.") return t("diagnostic.noEngine");
  let result = message;
  for (const [prefix, key] of prefixes) result = result.replace(prefix, t(`diagnostic.${key}`));
  return result;
}
