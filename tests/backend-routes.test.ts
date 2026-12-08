import { afterEach, describe, expect, it, vi } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  adminGet, challengePost, configGet, logoutPost, sessionPost, walletGet,
} from "../src/server/routes";

const origin = "http://localhost:3000";

function post(path: string, body: unknown, site = origin, cookie?: string) {
  return new Request(`${origin}${path}`, {
    method: "POST",
    headers: { origin: site, "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
}

function testConfig() {
  vi.stubEnv("APP_ORIGIN", origin);
  vi.stubEnv("WELCOME_DB_PATH", ":memory:");
  vi.stubEnv("ATLANTIC_RPC_URL", "");
  vi.stubEnv("WELCOME_SPONSOR_ADDRESS", "");
  vi.stubEnv("WELCOME_ONBOARDING_ADDRESS", "");
}

afterEach(() => vi.unstubAllEnvs());

describe("backend routes", () => {
  it("returns an honest setup state and validates the wallet input", async () => {
    testConfig();
    const config = await configGet();
    expect(await config.json()).toMatchObject({ configured: false, chainId: 688689, sponsor: null, onboarding: null });
    const address = privateKeyToAccount(generatePrivateKey()).address;
    const wallet = await walletGet(new Request(`${origin}/api/wallet?address=${address}`));
    expect(await wallet.json()).toMatchObject({ address, active: false, eligibility: "setup", history: [], balanceWei: null });
    const invalid = await walletGet(new Request(`${origin}/api/wallet?address=unknown`));
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ code: "invalid_wallet" });
  });

  it("protects authenticated routes and clears wallet sessions on disconnect", async () => {
    testConfig();
    const account = privateKeyToAccount(generatePrivateKey());
    const denied = await challengePost(post("/api/auth/challenge", { address: account.address }, "https://other.example"));
    expect(denied.status).toBe(403);
    const challenge = await challengePost(post("/api/auth/challenge", { address: account.address }));
    const { message } = await challenge.json() as { message: string };
    const signature = await account.signMessage({ message });
    const session = await sessionPost(post("/api/auth/session", { address: account.address, message, signature }));
    const cookie = session.headers.get("set-cookie")!;
    expect(session.status).toBe(200);
    expect(cookie).toContain("HttpOnly; SameSite=Strict");
    const sessionCookie = cookie.split(";")[0];
    const createRequest = () => new Request(`${origin}/api/admin`, { headers: { cookie: sessionCookie } });
    expect((await adminGet(createRequest())).status).toBe(503);
    const logout = await logoutPost(post("/api/auth/logout", {}, origin, sessionCookie));
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await adminGet(createRequest())).status).toBe(401);
  });
});
