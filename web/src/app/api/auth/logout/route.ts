import { NextRequest, NextResponse } from "next/server";
import { getAuthConfig } from "@/lib/auth/config";
import {
  clearSessionCookie,
  removeRequestSession,
} from "@/lib/auth/session";
import { rejectCrossOriginWrite } from "@/lib/auth/request-security";

export async function GET() {
  return NextResponse.json({ error: "post_required" }, {
    status: 405, headers: { Allow: "POST", "Cache-Control": "no-store" },
  });
}

export async function POST(request: NextRequest) {
  const rejected = rejectCrossOriginWrite(request);
  if (rejected) return rejected;
  const config = getAuthConfig();
  try {
    await removeRequestSession(request);
  } catch {
    return NextResponse.json({ error: "logout_not_confirmed" }, {
      status: 503, headers: { "Cache-Control": "no-store" },
    });
  }

  const webOrigin = new URL(config.webBaseUrl);
  const localSrp = process.env.AGORA_WEB_ALLOW_LOCAL_HTTP === "true"
    && webOrigin.protocol === "http:"
    && ["localhost", "127.0.0.1", "[::1]"].includes(webOrigin.hostname);
  // Local SRP does not create a Cognito managed-login cookie. Its loopback
  // origin need not be registered as a hosted Cognito logout destination.
  const destination = localSrp
    ? new URL("/login", webOrigin)
    : new URL("/logout", `${config.cognitoDomain}/`);
  if (!localSrp) {
    destination.search = new URLSearchParams({
      client_id: config.clientId,
      logout_uri: config.webBaseUrl,
    }).toString();
  }

  const response = request.headers.get("accept")?.includes("application/json")
    ? NextResponse.json({ logout_url: localSrp ? "/login" : destination.toString() },
      { headers: { "Cache-Control": "no-store" } })
    : NextResponse.redirect(destination, 303);
  clearSessionCookie(response);
  return response;
}
