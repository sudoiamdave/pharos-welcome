import type { DatabaseSync } from "node:sqlite";
import { getAddress, isAddress, isHex, type Address, type Hex } from "viem";
import { inTransaction } from "./db";

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export function json(value: unknown, options: ResponseInit = {}): Response {
  const headers = new Headers(options.headers);
  headers.set("Cache-Control", "no-store");
  return Response.json(value, { ...options, headers });
}

export async function endpoint(handler: () => Response | Promise<Response>): Promise<Response> {
  try {
    return await handler();
  } catch (error) {
    if (error instanceof ApiError) return json({ code: error.code, error: error.message }, { status: error.status });
    return json({ code: "temporarily_unavailable", error: "Could not complete the request. Try again shortly." }, { status: 503 });
  }
}

export function addressInput(value: unknown): Address {
  if (typeof value !== "string" || !isAddress(value)) throw new ApiError(400, "invalid_wallet", "Enter a valid wallet address.");
  return getAddress(value);
}

export function hexInput(value: unknown, maxBytes: number, bytes?: number): Hex {
  if (typeof value !== "string" || value.length % 2 !== 0 || !isHex(value, { strict: true }) ||
      value.length > 2 + maxBytes * 2 || (bytes !== undefined && value.length !== 2 + bytes * 2)) {
    throw new ApiError(400, "invalid_hex", "The request contains invalid transaction data.");
  }
  return value;
}

export function validOrigin(request: Request, configuredOrigin?: string): string {
  const origin = configuredOrigin ?? new URL(request.url).origin;
  if (request.headers.get("origin") !== origin) {
    throw new ApiError(403, "wrong_origin", "Open this action from Pharos Welcome.");
  }
  return origin;
}

export async function input(request: Request): Promise<Record<string, unknown>> {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
    throw new ApiError(415, "invalid_content_type", "Send a JSON request.");
  }
  const stream = request.body?.getReader();
  if (!stream) throw new ApiError(400, "missing_body", "The request is empty.");
  const decoder = new TextDecoder();
  let bytes = 0;
  let content = "";
  for (;;) {
    const part = await stream.read();
    if (part.done) break;
    bytes += part.value.byteLength;
    if (bytes > 16_384) {
      await stream.cancel();
      throw new ApiError(413, "body_too_large", "The request is too large.");
    }
    content += decoder.decode(part.value, { stream: true });
  }
  try {
    const data: unknown = JSON.parse(content + decoder.decode());
    if (data !== null && typeof data === "object" && !Array.isArray(data)) return data as Record<string, unknown>;
  } catch {
    // The input boundary reports malformed JSON uniformly.
  }
  throw new ApiError(400, "invalid_json", "Send a valid JSON object.");
}

export function limitRequests(db: DatabaseSync, scope: string, subject: string, limit: number): void {
  const window = Math.floor(Date.now() / 60_000);
  inTransaction(db, () => {
    db.prepare("DELETE FROM requests WHERE window < ?").run(window - 1);
    const old = db.prepare("SELECT count FROM requests WHERE scope=? AND subject=? AND window=?").get(scope, subject, window);
    if (Number(old?.count ?? 0) >= limit) throw new ApiError(429, "rate_limited", "Too many requests. Wait a minute and try again.");
    db.prepare(`INSERT INTO requests VALUES (?, ?, ?, 1)
      ON CONFLICT (scope, subject, window) DO UPDATE SET count=count+1`).run(scope, subject, window);
  });
}
