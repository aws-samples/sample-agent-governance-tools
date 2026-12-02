import { NextRequest, NextResponse } from "next/server";

const SESSION_COOKIE = "agora_session";

export function proxy(request: NextRequest) {
  if (["/admin/dashboard", "/admin/tools"].some(path =>
    request.nextUrl.pathname === path || request.nextUrl.pathname.startsWith(`${path}/`))) {
    return new NextResponse("Not found", {status: 404});
  }
  if (request.cookies.has(SESSION_COOKIE)) {
    return NextResponse.next();
  }

  const login = new URL("/login", request.url);
  login.searchParams.set(
    "returnTo",
    `${request.nextUrl.pathname}${request.nextUrl.search}`,
  );
  return NextResponse.redirect(login);
}

export const config = {
  matcher: [
    "/admin/dashboard/:path*",
    "/admin/tools/:path*",
    "/catalog/:path*",
    "/governance/:path*",
    "/playground/:path*",
  ],
};
