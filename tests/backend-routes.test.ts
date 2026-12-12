import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { closeDatabase } from "../src/server/db";
import {
  adminGet, challengePost, configGet, cronGet, logoutPost, sessionPost, walletGet,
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
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("MONGODB_URI", "");
  vi.stubEnv("MONGODB_DB", "");
  vi.stubEnv("ATLANTIC_RPC_URL", "");
  vi.stubEnv("WELCOME_SPONSOR_ADDRESS", "");
  vi.stubEnv("WELCOME_ONBOARDING_ADDRESS", "");
}

afterEach(async () => {
  await closeDatabase();
  vi.unstubAllEnvs();
});

function testHostedConfig() {
  testConfig();
  vi.stubEnv("VERCEL", "1");
  vi.stubEnv("ATLANTIC_RPC_URL", "https://atlantic-fixture.invalid");
  vi.stubEnv("WELCOME_SPONSOR_ADDRESS", "0x0000000000000000000000000000000000000061");
  vi.stubEnv("WELCOME_ONBOARDING_ADDRESS", "0x0000000000000000000000000000000000000062");
  vi.stubEnv("WELCOME_DEPLOY_BLOCK", "100");
}

describe("backend routes", () => {
  it("requires the configured bearer token before entering the scheduled indexer", async () => {
    testConfig();
    const request = (authorization: string) => new Request(`${origin}/api/cron/indexer`, { headers: { authorization } });
    vi.stubEnv("CRON_SECRET", "");
    expect((await cronGet(request("Bearer unexpected"))).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "test-cron-secret");
    expect((await cronGet(request("Bearer wrong"))).status).toBe(401);
    const response = await cronGet(request("Bearer test-cron-secret"));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "setup_required" });
  });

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

  it("keeps public setup status readable when an optional signer key is unusable", async () => {
    testConfig();
    vi.stubEnv("DEMO_OPERATOR_PRIVATE_KEY", "0x" + "0".repeat(64));
    vi.stubEnv("VOUCHER_ISSUER_PRIVATE_KEY", "0x" + "f".repeat(64));
    const config = await configGet();
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({ configured: false, funder: null });
  });

  it("reports missing shared storage when a configured Vercel instance handles a request", async () => {
    testHostedConfig();
    const response = await configGet();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "storage_unavailable" });
  });

  it("keeps MongoDB connection details out of storage errors", async () => {
    testHostedConfig();
    vi.stubEnv("MONGODB_URI", "mongodb+srv://fixture:database-fixture-token@storage-fixture.invalid:443");
    vi.stubEnv("MONGODB_DB", "welcome_routes");
    const response = await configGet();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      code: "storage_unavailable", error: "Shared MongoDB storage is unavailable.",
    });
  });

  it("protects authenticated routes and clears wallet sessions on disconnect", async () => {
    testConfig();
    vi.stubEnv("MONGODB_URI", process.env.TEST_MONGODB_URI);
    vi.stubEnv("MONGODB_DB", `welcome_routes_${randomUUID().replaceAll("-", "")}`);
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
