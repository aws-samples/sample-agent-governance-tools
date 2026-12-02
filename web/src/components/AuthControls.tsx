"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { currentReturnTo, getAuthSession, postLogout, type AuthSession } from "@/lib/auth-client";

type SessionState =
  | { status: "loading" }
  | { status: "ready"; session: AuthSession }
  | { status: "error" };

function initials(principal: string): string {
  const parts = principal
    .split(/[\s.@_-]+/)
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    return "U";
  }
  return parts
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
}

export function AuthControls() {
  const t = useTranslations("auth");
  const [state, setState] = useState<SessionState>({ status: "loading" });
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [logoutFailed, setLogoutFailed] = useState(false);
  const logoutPending = useRef(false);

  const loadSession = useCallback((signal?: AbortSignal) => {
    setState({ status: "loading" });
    getAuthSession(signal)
      .then((session) => setState({ status: "ready", session }))
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        setState({ status: "error" });
      });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    getAuthSession(controller.signal)
      .then((session) => setState({ status: "ready", session }))
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        setState({ status: "error" });
      });
    return () => controller.abort();
  }, []);

  if (state.status === "loading") {
    return (
      <div
        className="h-8 w-20 animate-pulse rounded-lg bg-muted sm:w-40"
        aria-label={t("session.checking")}
      />
    );
  }

  if (state.status === "error") {
    return (
      <div className="flex h-8 items-center gap-2 text-xs">
        <span className="hidden text-red-700 sm:inline">{t("session.error")}</span>
        <button
          type="button"
          onClick={() => loadSession()}
          className="h-8 rounded-lg border border-input bg-card px-3 font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t("action.retry")}
        </button>
      </div>
    );
  }

  if (!state.session.authenticated) {
    return (
      <button
        type="button"
        onClick={() =>
          window.location.assign(`/login?returnTo=${encodeURIComponent(currentReturnTo())}`)
        }
        className="inline-flex h-8 items-center justify-center rounded-lg border border-input bg-card px-3 text-xs font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {t("action.login")}
      </button>
    );
  }

  const name =
    state.session.display_name?.trim() ||
    state.session.principal_id?.trim() ||
    t("session.fallbackName");
  const email = state.session.email?.trim();
  const role = state.session.roles?.includes("admin") ? t("role.admin") : t("role.user");
  // 큰 줄엔 이름, 작은 줄엔 email(있으면). email이 없거나 이름과 같으면 역할을 보여줘요.
  const subline = email && email !== name ? email : role;

  async function logout() {
    if (logoutPending.current) return;
    logoutPending.current = true;
    setIsLoggingOut(true);
    setLogoutFailed(false);
    try {
      window.location.assign(await postLogout());
    } catch {
      setLogoutFailed(true);
      setIsLoggingOut(false);
      logoutPending.current = false;
    }
  }

  return (
    <div className="flex min-w-0 items-center gap-2">
      <span
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground"
        aria-hidden="true"
      >
        {initials(name)}
      </span>
      <span className="hidden min-w-0 sm:block">
        <span className="block max-w-40 truncate text-sm font-semibold text-foreground" title={name}>
          {name}
        </span>
        <span
          className="block max-w-40 truncate text-[11px] leading-tight text-muted-foreground"
          title={subline}
        >
          {subline}
        </span>
      </span>
      <button
        type="button"
        onClick={() => void logout()}
        disabled={isLoggingOut}
        className="h-8 shrink-0 rounded-lg px-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:px-3"
      >
        {isLoggingOut ? t("action.loggingOut") : t("action.logout")}
      </button>
      {logoutFailed && <span role="alert" className="max-w-48 text-xs text-red-700">{t("session.logoutFailed")}</span>}
    </div>
  );
}
