import { isSafeHref } from "./markdown.ts";

/** Explicit navigation only: no prefetch, application tokens or referrer are added. */
export async function openUntrustedLink(
  href: string,
  confirm: (destination: string) => Promise<boolean>,
  open: (destination: string, target: string, features: string) => unknown,
): Promise<void> {
  if (!isSafeHref(href)) return;
  const destination = href.trim();
  if (await confirm(destination)) open(destination, "_blank", "noopener,noreferrer");
}
