import "server-only";

import { getAuthConfig } from "./config";

/** Cookie authority is bound to the configured origin, never a forwarded Host. */
export function rejectCrossOriginWrite(request: Request): Response | null {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return null;
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  if (origin !== getAuthConfig().webBaseUrl
    || (site !== null && site !== "same-origin" && site !== "none")) {
    return Response.json({ error: "origin_rejected" }, {
      status: 403, headers: { "Cache-Control": "no-store" },
    });
  }
  return null;
}

export function rejectNonJsonBody(request: Request): Response | null {
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase()
    !== "application/json") {
    return Response.json({ error: "json_required" }, {
      status: 415, headers: { "Cache-Control": "no-store" },
    });
  }
  return null;
}

export class RequestBodyTooLarge extends Error {}

/** Reject oversized bodies while reading, not after unbounded buffering. */
export async function readBoundedBody(request: Request, limit: number): Promise<ArrayBuffer> {
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > limit)) {
    throw new RequestBodyTooLarge("Request payload too large");
  }
  const reader = request.body?.getReader();
  if (!reader) return new ArrayBuffer(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new RequestBodyTooLarge("Request payload too large");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return body.buffer;
}

export async function readSessionJson(request: Request): Promise<unknown> {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(
    await readBoundedBody(request, 40_960)));
}
