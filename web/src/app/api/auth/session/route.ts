import { NextRequest, NextResponse } from "next/server";
import {
  authenticatedSession,
  clearSessionCookie,
  createSession,
  setSessionCookie,
} from "@/lib/auth/session";
import { parseSessionPayload } from "@/lib/auth/session-payload";
import { readSessionJson, rejectCrossOriginWrite, rejectNonJsonBody } from "@/lib/auth/request-security";

export async function GET(request: NextRequest) {
  const session = await authenticatedSession(request);
  if (!session) {
    const response = NextResponse.json(
      { authenticated: false },
      { headers: { "Cache-Control": "no-store" } },
    );
    clearSessionCookie(response);
    return response;
  }
  return NextResponse.json(
    {
      authenticated: true,
      display_name: session.displayName,
      email: session.principal.email,
      principal_id: session.principal.principal_id,
      roles: session.principal.roles,
      team: session.principal.team,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: NextRequest) {
  const rejected = rejectCrossOriginWrite(request) ?? rejectNonJsonBody(request);
  if (rejected) return rejected;
  let raw: unknown;
  try {
    raw = await readSessionJson(request);
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const payload = parseSessionPayload(raw);
  if (!payload) {
    return NextResponse.json({ error: "invalid_tokens" }, { status: 400 });
  }

  try {
    // SRP 응답에는 token_type이 없으므로 기존 세션 계약에 맞춰 보완한다.
    // 위조 또는 다른 client의 token은 createSession의 /api/me 검증에서 거부된다.
    const { displayName, opaqueSessionId, principal } = await createSession(
      { ...payload, token_type: "Bearer" },
    );
    const response = NextResponse.json(
      {
        authenticated: true,
        display_name: displayName,
        email: principal.email,
        principal_id: principal.principal_id,
        roles: principal.roles,
        team: principal.team,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
    setSessionCookie(response, opaqueSessionId);
    return response;
  } catch {
    const response = NextResponse.json(
      { authenticated: false, error: "rejected" },
      { status: 401 },
    );
    clearSessionCookie(response);
    return response;
  }
}
