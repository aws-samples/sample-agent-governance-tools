"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import {
  currentReturnTo,
  getAuthSession,
  type AuthSession,
} from "@/lib/auth-client";

type GuardState =
  | { status: "loading" }
  | { status: "ready"; session: AuthSession }
  | { status: "error" };

export function AdminGuard({
  children,
  embedded = false,
}: {
  children: React.ReactNode;
  embedded?: boolean;
}) {
  const t = useTranslations("admin");
  const [state, setState] = useState<GuardState>({ status: "loading" });
  const frameClass = embedded
    ? "flex min-h-[40vh] items-center justify-center px-5"
    : "flex min-h-screen items-center justify-center px-5";

  useEffect(() => {
    const controller = new AbortController();
    getAuthSession(controller.signal)
      .then((session) => {
        if (!session.authenticated) {
          window.location.replace(
            `/login?returnTo=${encodeURIComponent(currentReturnTo())}`,
          );
          return;
        }
        setState({ status: "ready", session });
      })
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
        role="status"
        className={`${frameClass} text-sm text-muted-foreground`}
      >
        {t("guard.checking")}
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className={frameClass}>
        <p className="text-sm text-red-700">{t("guard.error")}</p>
      </div>
    );
  }

  if (!state.session.roles?.includes("admin")) {
    return (
      <div className={frameClass}>
        <section className="w-full max-w-md" aria-labelledby="access-denied-title">
          <p className="text-xs font-medium text-red-700">403</p>
          <h1 id="access-denied-title" className="mt-2 text-xl font-semibold">
            {t("guard.deniedTitle")}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {t("guard.deniedDescription")}
          </p>
          <Link
            href="/catalog/browse"
            className="mt-6 inline-flex h-9 items-center justify-center rounded-lg border border-input bg-card px-3 text-sm font-medium hover:bg-accent"
          >
            {t("guard.goToCatalog")}
          </Link>
        </section>
      </div>
    );
  }

  return children;
}
