import { getAddress, isAddress, isHex, type Address, type Hex } from "viem";
import { isDuplicateKey, type Database } from "./db";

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
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), 5_000);
  const signal = AbortSignal.any([request.signal, deadline.signal]);
  const cancel = () => { void stream.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancel, { once: true });
  let bytes = 0;
  let content = "";
  try {
    for (;;) {
      if (signal.aborted) throw new ApiError(408, "body_timeout", "The request body did not finish. Try again.");
      const part = await stream.read();
      if (signal.aborted) throw new ApiError(408, "body_timeout", "The request body did not finish. Try again.");
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 16_384) throw new ApiError(413, "body_too_large", "The request is too large.");
      content += decoder.decode(part.value, { stream: true });
    }
    const data: unknown = JSON.parse(content + decoder.decode());
    if (data !== null && typeof data === "object" && !Array.isArray(data)) return data as Record<string, unknown>;
    throw new ApiError(400, "invalid_json", "Send a valid JSON object.");
  } catch (error) {
    cancel();
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "invalid_json", "Send a valid JSON object.");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    stream.releaseLock();
  }
}

export async function limitRequests(db: Database, scope: string, subject: string, limit: number) {
  const window = Math.floor(Date.now() / 60_000);
  const requests = db.collection<{ scope: string; subject: string; window: number; count: number; expiry: Date }>("requests");
  const available = { scope, subject, window, count: { $lt: limit } };
  const increment = { $inc: { count: 1 } };
  try {
    await requests.updateOne(available, {
      ...increment, $setOnInsert: { expiry: new Date((window + 2) * 60_000) },
    }, { upsert: true });
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    // A concurrent first request may have inserted this window before our upsert.
    const updated = await requests.updateOne(available, increment);
    if (!updated.matchedCount) throw new ApiError(429, "rate_limited", "Too many requests. Wait a minute and try again.");
  }
}
