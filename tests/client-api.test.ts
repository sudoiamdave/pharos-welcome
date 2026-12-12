import { afterEach, describe, expect, it, vi } from "vitest";
import type { Address, Hex } from "viem";
import { api, signIn } from "../src/components/wallet-provider";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function stallFetch(_path: string, options: RequestInit) {
  return new Promise<Response>((_resolve, reject) => {
    const signal = options.signal;
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((settle, fail) => { resolve = settle; reject = fail; });
  return { promise, resolve, reject };
}

describe("browser API requests", () => {
  it("stops waiting when the response stalls", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", stallFetch);

    const result = expect(api("/api/config")).rejects.toMatchObject({ code: "request_timeout" });
    await vi.advanceTimersByTimeAsync(40_000);
    await result;
  });

  it("preserves cancellation by the calling component", async () => {
    vi.stubGlobal("fetch", stallFetch);
    const controller = new AbortController();
    const done = expect(api("/api/config", undefined, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await done;
  });

  it.each(["not JSON", "null", "[]"])("rejects an invalid successful response %s", async (body) => {
    vi.stubGlobal("fetch", async () => new Response(body, { status: 200 }));
    await expect(api("/api/config")).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("preserves structured server errors", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ code: "transaction_in_progress", error: "Confirming a transaction." }, { status: 409 }));
    await expect(api("/api/sponsor/prepare", { action: "register" })).rejects.toMatchObject({
      status: 409,
      code: "transaction_in_progress",
      message: "Confirming a transaction.",
    });
  });

  it("waits for a pending logout before issuing the next session", async () => {
    const logout = deferred<Response>();
    const started = deferred<void>();
    const fetchMock = vi.fn((path: string) => {
      if (path === "/api/auth/logout") {
        started.resolve();
        return logout.promise;
      }
      return Promise.resolve(Response.json({ authenticated: true }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const signOut = api("/api/auth/logout", {});
    await started.promise;
    const connect = api("/api/auth/session", {});
    try {
      expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(["/api/auth/logout"]);
    } finally {
      logout.resolve(Response.json({ ended: true }));
      await Promise.all([signOut, connect]);
    }
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(["/api/auth/logout", "/api/auth/session"]);
  });

  it("cancels a delayed sign-in when the wallet transition is superseded", async () => {
    const controller = new AbortController();
    const requested = deferred<void>();
    const response = deferred<Response>();
    vi.stubGlobal("fetch", (path: string, options: RequestInit) => {
      if (path === "/api/auth/challenge") return Promise.resolve(Response.json({ message: "Sign in" }));
      requested.resolve();
      options.signal?.addEventListener("abort", () => response.reject(options.signal?.reason), { once: true });
      return response.promise;
    });
    const result = signIn("0x0000000000000000000000000000000000000001" as Address, async () => "0x01" as Hex, controller.signal);
    await requested.promise;
    controller.abort();
    await Promise.resolve();
    response.resolve(Response.json({ authenticated: true }));
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
  });
});
