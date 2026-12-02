import { NextRequest } from "next/server";
import { getTranslations } from "next-intl/server";
import { getAuthConfig } from "@/lib/auth/config";
import { authenticatedSession } from "@/lib/auth/session";
import { readBoundedBody, rejectCrossOriginWrite, rejectNonJsonBody, RequestBodyTooLarge } from "@/lib/auth/request-security";

const STRIPPED_REQUEST_HEADERS = [
  "authorization",
  "connection",
  "content-length",
  "cookie",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];

// 요청 쪽 `x-agora-*` 제거 규칙을 **응답에 대칭으로 옮기지 마세요.** 요청 헤더를 지우는 건
// 클라이언트가 신원·인가 입력을 스스로 정하는 걸 막기 위한 거예요. 응답 쪽 `X-Agora-*` 는
// 백엔드가 만든 값이고, 그중 `X-Agora-Excluded-Operations` 는 ZIP 다운로드에서 빠진 도구를
// 화면에 알리는 유일한 통로예요(`playground/router._EXCLUDED_OPERATIONS_HEADER`).
// 여기 넣으면 알림이 조용히 사라지고, 사용자는 줄어든 도구 집합을 모른 채 로컬을 돌려요.
const STRIPPED_RESPONSE_HEADERS = [
  "connection",
  "content-length",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "set-cookie",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];

type RouteContext = {
  params: Promise<{ path: string[] }>;
};

async function proxy(request: NextRequest, context: RouteContext): Promise<Response> {
  const rejected = rejectCrossOriginWrite(request);
  if (rejected) return rejected;
  // Current cookie-authorized API writes are JSON or bodyless. S3 byte uploads
  // go directly to their presigned URL rather than through this BFF.
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method)
    && request.body !== null) {
    const invalidType = rejectNonJsonBody(request);
    if (invalidType) return invalidType;
  }
  const started = performance.now();
  const session = await authenticatedSession(request);
  const sessionMs = performance.now() - started;
  if (!session) {
    // 이 `detail` 문자열은 `lib/api/client.ts` 가 `ApiError.message` 로 만들어 화면에
    // 그대로 띄워요. 라우트 핸들러라 훅은 못 쓰지만 `getTranslations` 는 쓸 수 있어요
    // (로케일은 `agora_locale` 쿠키 → `Accept-Language` 순으로 `i18n/request.ts` 가 판정).
    // 번역이 실패해도 401 자체는 반드시 내려가야 해서 폴백을 둬요 — 로그인 리다이렉트가
    // 이 응답에 걸려 있어 500 으로 바뀌면 로그인 자체가 막혀요.
    let detail = "로그인이 필요해요.";
    try {
      const t = await getTranslations("common");
      detail = t("error.loginRequired");
    } catch {
      // 폴백(ko 원문)을 그대로 써요.
    }
    return Response.json(
      { detail },
      {
        status: 401,
        headers: {
          "Cache-Control": "no-store",
          "WWW-Authenticate": "Bearer",
        },
      },
    );
  }

  const { path } = await context.params;
  const { apiUrl } = getAuthConfig();
  const target = new URL(
    path.map((segment) => encodeURIComponent(segment)).join("/"),
    `${apiUrl}/`,
  );
  target.search = request.nextUrl.search;

  const headers = new Headers(request.headers);
  for (const header of STRIPPED_REQUEST_HEADERS) {
    headers.delete(header);
  }
  for (const header of [...headers.keys()]) {
    if (header.toLowerCase().startsWith("x-agora-")) {
      headers.delete(header);
    }
  }
  headers.set("Authorization", `Bearer ${session.accessToken}`);

  let body: ArrayBuffer | undefined;
  try {
    body = request.method === "GET" || request.method === "HEAD"
      ? undefined : await readBoundedBody(request, 8 * 1024 * 1024);
  } catch (error) {
    return Response.json({ error: error instanceof RequestBodyTooLarge ? "payload_too_large" : "invalid_body" },
      { status: error instanceof RequestBodyTooLarge ? 413 : 400, headers: { "Cache-Control": "no-store" } });
  }
  const upstreamStarted = performance.now();
  const upstream = await fetch(target, {
    method: request.method,
    body,
    cache: "no-store",
    headers,
    redirect: "manual",
    signal: request.signal,
  });
  const responseHeaders = new Headers(upstream.headers);
  for (const header of STRIPPED_RESPONSE_HEADERS) {
    responseHeaders.delete(header);
  }
  responseHeaders.set("Cache-Control", "no-store");
  responseHeaders.append(
    "Server-Timing",
    `session;dur=${sessionMs.toFixed(1)}, upstream;dur=${(performance.now() - upstreamStarted).toFixed(1)}`,
  );
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
export const OPTIONS = proxy;

