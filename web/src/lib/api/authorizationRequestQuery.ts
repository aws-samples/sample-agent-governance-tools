/** Wire query shared by the request URL and SWR key. No browser or API dependencies. */
export type AuthorizationRequestSortKey =
  | "agentName"
  | "assetName"
  | "operationId"
  | "requestJustification"
  | "requestedByName"
  | "requestedByEmail"
  | "requestedAt"
  | "approvedAt"
  | "progress";

export type AuthorizationRequestScope = "actionable" | "requested" | "all";

export type AuthorizationRequestOptions = {
  include?: AuthorizationRequestScope;
  page: number;
  pageSize: number;
  agentName?: string;
  requester?: string;
  requestedFrom?: string;
  requestedTo?: string;
  sortBy: AuthorizationRequestSortKey;
  sortDir: "asc" | "desc";
  locale: "ko" | "en";
};

export function authorizationRequestQuery(
  options: AuthorizationRequestScope | AuthorizationRequestOptions = "actionable",
): string {
  const query = new URLSearchParams({
    include: typeof options === "string" ? options : options.include ?? "actionable",
  });
  // Existing callers keep their unpaged response and legacy limit.
  if (typeof options === "string") return query.toString();
  query.set("page", String(options.page));
  query.set("page_size", String(options.pageSize));
  query.set("sort_by", options.sortBy);
  query.set("sort_dir", options.sortDir);
  query.set("locale", options.locale);
  for (const [key, value] of [
    ["agent_name", options.agentName],
    ["requester", options.requester],
    ["requested_from", options.requestedFrom],
    ["requested_to", options.requestedTo],
  ] as const) {
    if (value?.trim()) query.set(key, value.trim());
  }
  return query.toString();
}

/** Empty results have one navigable UI position, even when the API reports zero pages. */
export function authorizationPageBounds(requestedPage: number, totalPages: number) {
  const pages = Math.max(1, totalPages);
  const page = Math.max(1, Math.min(requestedPage, pages));
  return { page, totalPages: pages, hasPrevious: page > 1, hasNext: page < pages };
}
