import { DEFAULT_RETURN_TO, safeReturnTo } from "@/lib/auth/return-to";
import { singleFlight, waitFor } from "@/lib/inFlight";

export { safeReturnTo } from "@/lib/auth/return-to";

export interface AuthSession {
  authenticated: boolean;
  display_name?: string;
  email?: string;
  principal_id?: string;
  roles?: string[];
  team?: string;
}

function isAuthSession(value: unknown): value is AuthSession {
  if (!value || typeof value !== "object") {
    return false;
  }

  const session = value as Record<string, unknown>;
  return (
    typeof session.authenticated === "boolean" &&
    (session.display_name === undefined || typeof session.display_name === "string") &&
    (session.email === undefined || typeof session.email === "string") &&
    (session.principal_id === undefined || typeof session.principal_id === "string") &&
    (session.team === undefined || typeof session.team === "string") &&
    (session.roles === undefined ||
      (Array.isArray(session.roles) && session.roles.every((role) => typeof role === "string")))
  );
}

const sessionChecks = singleFlight<number, AuthSession>();
let sessionGeneration = 0;

export function getAuthSession(signal?: AbortSignal): Promise<AuthSession> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return waitFor(sessionChecks(sessionGeneration, readAuthSession), signal);
}

async function readAuthSession(): Promise<AuthSession> {
  const response = await fetch("/api/auth/session", {
    cache: "no-store",
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    throw new Error(`세션 확인에 실패했습니다. (${response.status})`);
  }

  const session: unknown = await response.json();
  if (!isAuthSession(session)) {
    throw new Error("세션 응답 형식이 올바르지 않습니다.");
  }

  return session;
}

export async function postSession(tokens: {
  id_token: string;
  access_token: string;
  refresh_token: string;
  expires_in: number;
}): Promise<AuthSession> {
  // A new login must never join a check of the previous browser session.
  sessionGeneration++;
  const response = await fetch("/api/auth/session", {
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(tokens),
  });

  if (!response.ok) {
    throw new Error(`세션 생성에 실패했습니다. (${response.status})`);
  }
  const session: unknown = await response.json();
  sessionGeneration++;
  if (!isAuthSession(session)) {
    throw new Error("세션 응답 형식이 올바르지 않습니다.");
  }
  return session;
}

export function loginUrl(returnTo?: string): string {
  const params = new URLSearchParams({
    returnTo: safeReturnTo(returnTo),
  });
  return `/api/auth/login?${params.toString()}`;
}

export async function postLogout(): Promise<string> {
  sessionGeneration++;
  const response = await fetch("/api/auth/logout", {
    method: "POST", credentials: "same-origin", cache: "no-store",
    headers: { Accept: "application/json" },
    redirect: "error",
  });
  if (!response.ok) throw new Error(`Sign-out could not be confirmed (${response.status})`);
  const result: unknown = await response.json();
  const destination = result && typeof result === "object"
    ? (result as Record<string, unknown>).logout_url : undefined;
  let validDestination = destination === "/login";
  if (!validDestination && typeof destination === "string") {
    try { validDestination = new URL(destination).protocol === "https:"; } catch { /* Invalid URL. */ }
  }
  if (typeof destination !== "string" || !validDestination) {
    throw new Error("Invalid sign-out destination");
  }
  sessionGeneration++;
  return destination;
}

export function currentReturnTo(): string {
  if (typeof window === "undefined") {
    return DEFAULT_RETURN_TO;
  }
  return safeReturnTo(`${window.location.pathname}${window.location.search}${window.location.hash}`);
}
