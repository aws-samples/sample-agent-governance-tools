"use client";

import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import {
  clearSrpCache,
  confirmPasswordReset,
  requestPasswordReset,
  signIn,
} from "@/lib/auth-srp";
import type { SrpTokens } from "@/lib/auth-srp";
import {
  getAuthSession,
  loginUrl,
  postSession,
  safeReturnTo,
} from "@/lib/auth-client";
import { loginErrorMessageKey } from "@/lib/auth/login-errors";

type LoginMode =
  | "checking"
  | "form"
  | "new_password"
  | "forgot"
  | "reset";

// `authError` 쿼리 파라미터 값 → `auth` namespace 의 메시지 키.
// ⚠️ 왼쪽(키)은 «데이터» 예요 — 백엔드 콜백이 붙이는 슬러그라 바꾸면 매핑이 조용히 깨져요.
const AUTH_ERROR_MESSAGE_KEYS: Record<string, string> = {
  invalid_callback: "loginError.invalidCallback",
  expired_state: "loginError.expiredState",
  token_exchange_failed: "loginError.tokenExchangeFailed",
  identity_rejected: "loginError.identityRejected",
};

export default function LoginClient() {
  const router = useRouter();
  const t = useTranslations("auth");
  const returnTo = useRef("/catalog/browse");
  const pendingComplete = useRef<
    ((newPassword: string) => Promise<SrpTokens>) | null
  >(null);
  const [mode, setMode] = useState<LoginMode>("checking");
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(window.location.search);
    returnTo.current = safeReturnTo(params.get("returnTo"));
    const authError = params.get("authError");
    if (authError) {
      Promise.resolve().then(() => {
        if (controller.signal.aborted) {
          return;
        }
        setError(t(AUTH_ERROR_MESSAGE_KEYS[authError] ?? "loginError.generic"));
        setMode("form");
      });
      return () => controller.abort();
    }

    getAuthSession(controller.signal)
      .then((session) => {
        if (session.authenticated) {
          router.replace(returnTo.current);
          return;
        }
        setMode("form");
      })
      .catch((sessionError: unknown) => {
        if (
          sessionError instanceof DOMException &&
          sessionError.name === "AbortError"
        ) {
          return;
        }
        setError(t("loginError.sessionCheckFailed"));
        setMode("form");
      });

    return () => controller.abort();
  }, [router, t]);

  async function promoteTokens(tokens: SrpTokens) {
    try {
      await postSession(tokens);
    } finally {
      // 세션 승격이 거부되거나 실패해도 refresh token 캐시를 브라우저에 남기지 않는다.
      await clearSrpCache();
    }
    router.replace(returnTo.current);
  }

  async function handleSignIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const result = await signIn(email.trim(), password);
      if (result.status === "new_password_required") {
        pendingComplete.current = result.complete;
        setPassword("");
        setMode("new_password");
        return;
      }
      await promoteTokens(result.tokens);
    } catch (signInError) {
      setError(t(loginErrorMessageKey(signInError)));
    } finally {
      setBusy(false);
    }
  }

  async function handleNewPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const complete = pendingComplete.current;
    if (!complete) {
      setError(t("loginError.challengeExpired"));
      setMode("form");
      return;
    }

    setBusy(true);
    try {
      const tokens = await complete(newPassword);
      await promoteTokens(tokens);
    } catch (challengeError) {
      setError(t(loginErrorMessageKey(challengeError)));
    } finally {
      setBusy(false);
    }
  }

  async function handleForgotPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await requestPasswordReset(email.trim());
      setMode("reset");
      setNotice(t("login.notice.codeSent"));
    } catch (resetError) {
      setError(t(loginErrorMessageKey(resetError)));
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await confirmPasswordReset(email.trim(), code.trim(), newPassword);
      setPassword("");
      setNewPassword("");
      setCode("");
      setMode("form");
      setNotice(t("login.notice.passwordChanged"));
    } catch (resetError) {
      setError(t(loginErrorMessageKey(resetError)));
    } finally {
      setBusy(false);
    }
  }

  function backToSignIn() {
    pendingComplete.current = null;
    setError(null);
    setNotice(null);
    setPassword("");
    setNewPassword("");
    setCode("");
    setMode("form");
  }

  const title =
    mode === "new_password"
      ? t("login.title.newPassword")
      : mode === "forgot"
        ? t("login.title.forgot")
        : mode === "reset"
          ? t("login.title.reset")
          : t("login.title.signIn");

  return (
    <main className="flex min-h-screen flex-col bg-background">
      <header className="flex h-14 items-center border-b border-border bg-card px-5">
        <span className="text-lg font-extrabold tracking-tight">Agora</span>
      </header>

      <div className="flex flex-1 items-center justify-center px-5 py-10">
        <section className="w-full max-w-sm" aria-labelledby="login-title">
          <div className="mb-5 flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-card">
            <Icon name="shield" size={19} className="text-foreground" />
          </div>
          <h1
            id="login-title"
            className="text-2xl font-semibold text-foreground"
          >
            {title}
          </h1>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            {mode === "new_password"
              ? t("login.subtitle.newPassword")
              : mode === "forgot"
                ? t("login.subtitle.forgot")
                : mode === "reset"
                  ? t("login.subtitle.reset")
                  : t("login.subtitle.signIn")}
          </p>

          <div className="mt-7 border-t border-border pt-6">
            {mode === "checking" ? (
              <div
                className="flex h-10 items-center gap-3 text-sm text-muted-foreground"
                role="status"
              >
                <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-input border-t-foreground" />
                {t("login.checkingSession")}
              </div>
            ) : (
              <>
                {notice && (
                  <p
                    className="mb-4 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 text-sm text-blue-800"
                    role="status"
                  >
                    {notice}
                  </p>
                )}
                {error && (
                  <p
                    className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800"
                    role="alert"
                  >
                    {error}
                  </p>
                )}

                {mode === "form" && (
                  <form onSubmit={handleSignIn} className="space-y-4">
                    <Field label={t("login.field.email")} htmlFor="login-email">
                      <Input
                        id="login-email"
                        name="email"
                        type="email"
                        autoComplete="username"
                        value={email}
                        onChange={(event) => setEmail(event.target.value)}
                        required
                        autoFocus
                      />
                    </Field>
                    <Field
                      label={t("login.field.password")}
                      htmlFor="login-password"
                      action={
                        <button
                          type="button"
                          className="text-xs font-medium text-blue-700 hover:text-blue-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => {
                            setError(null);
                            setNotice(null);
                            setMode("forgot");
                          }}
                        >
                          {t("login.action.forgotPassword")}
                        </button>
                      }
                    >
                      <Input
                        id="login-password"
                        name="password"
                        type="password"
                        autoComplete="current-password"
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        required
                      />
                    </Field>
                    <Button
                      type="submit"
                      className="w-full"
                      disabled={busy}
                    >
                      {busy ? t("login.action.signingIn") : t("login.action.signIn")}
                    </Button>
                  </form>
                )}

                {mode === "new_password" && (
                  <form onSubmit={handleNewPassword} className="space-y-4">
                    <Field
                      label={t("login.field.newPassword")}
                      htmlFor="challenge-password"
                    >
                      <Input
                        id="challenge-password"
                        type="password"
                        autoComplete="new-password"
                        minLength={12}
                        value={newPassword}
                        onChange={(event) => setNewPassword(event.target.value)}
                        required
                        autoFocus
                      />
                    </Field>
                    <Button
                      type="submit"
                      className="w-full"
                      disabled={busy}
                    >
                      {busy
                        ? t("login.action.settingPassword")
                        : t("login.action.setPassword")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className="w-full"
                      onClick={backToSignIn}
                      disabled={busy}
                    >
                      {t("login.action.backToSignIn")}
                    </Button>
                  </form>
                )}

                {mode === "forgot" && (
                  <form onSubmit={handleForgotPassword} className="space-y-4">
                    <Field label={t("login.field.email")} htmlFor="forgot-email">
                      <Input
                        id="forgot-email"
                        name="email"
                        type="email"
                        autoComplete="username"
                        value={email}
                        onChange={(event) => setEmail(event.target.value)}
                        required
                        autoFocus
                      />
                    </Field>
                    <Button
                      type="submit"
                      className="w-full"
                      disabled={busy}
                    >
                      {busy
                        ? t("login.action.sendingCode")
                        : t("login.action.sendCode")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className="w-full"
                      onClick={backToSignIn}
                      disabled={busy}
                    >
                      {t("login.action.backToSignIn")}
                    </Button>
                  </form>
                )}

                {mode === "reset" && (
                  <form onSubmit={handleConfirmReset} className="space-y-4">
                    <Field label={t("login.field.code")} htmlFor="reset-code">
                      <Input
                        id="reset-code"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        value={code}
                        onChange={(event) => setCode(event.target.value)}
                        required
                        autoFocus
                      />
                    </Field>
                    <Field
                      label={t("login.field.newPassword")}
                      htmlFor="reset-password"
                    >
                      <Input
                        id="reset-password"
                        type="password"
                        autoComplete="new-password"
                        minLength={12}
                        value={newPassword}
                        onChange={(event) => setNewPassword(event.target.value)}
                        required
                      />
                    </Field>
                    <Button
                      type="submit"
                      className="w-full"
                      disabled={busy}
                    >
                      {busy
                        ? t("login.action.changingPassword")
                        : t("login.action.changePassword")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className="w-full"
                      onClick={backToSignIn}
                      disabled={busy}
                    >
                      {t("login.action.backToSignIn")}
                    </Button>
                  </form>
                )}

                {mode === "form" && (
                  <div className="mt-6 border-t border-border pt-5">
                    <Button
                      type="button"
                      variant="outline"
                      className="w-full"
                      onClick={() =>
                        window.location.assign(loginUrl(returnTo.current))
                      }
                      disabled={busy}
                    >
                      <Icon name="external" size={16} />
                      {t("login.action.signInWithCognito")}
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}

function Field({
  label,
  htmlFor,
  action,
  children,
}: {
  label: string;
  htmlFor: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <label
          htmlFor={htmlFor}
          className="text-sm font-medium text-foreground"
        >
          {label}
        </label>
        {action}
      </div>
      {children}
    </div>
  );
}
