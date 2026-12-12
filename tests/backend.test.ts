import { MongoMemoryServer } from "mongodb-memory-server-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { input, limitRequests } from "../src/server/http";
import { createChallenge, hashText, sessionAddress, startSession } from "../src/server/session";
import { buildSweep, verifySweep } from "../src/server/activation-quote";
import { openDatabase } from "../src/server/db";
import { classifyReceipt, reconcilesSponsor, type ReceiptObservation } from "../src/server/settlement";
import { vaultSupportsSponsorship } from "../src/server/sponsor-pool";
import { openTestDatabase } from "./mongo-test";

const origin = "http://localhost:3000";
const user = privateKeyToAccount(generatePrivateKey());
const operator = privateKeyToAccount(generatePrivateKey());

it("finishes reading an interrupted JSON request with a typed timeout", async () => {
  vi.useFakeTimers();
  try {
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode("{")); },
    });
    const request = new Request(`${origin}/api/enroll`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body, duplex: "half",
    } as RequestInit);
    const checked = expect(input(request)).rejects.toMatchObject({ status: 408, code: "body_timeout" });
    await vi.advanceTimersByTimeAsync(5_000);
    await checked;
  } finally {
    vi.useRealTimers();
  }
});

it("rejects standalone MongoDB before reporting storage ready", async () => {
  const standalone = await MongoMemoryServer.create({
    binary: { version: "8.0.12" },
    instance: { ip: "127.0.0.1" },
  });
  try {
    await expect(openDatabase(standalone.getUri()).then((db) => db.close()))
      .rejects.toThrow("MongoDB requires a replica set or sharded cluster");
  } finally {
    await standalone.stop();
  }
}, 20_000);

it("requires the verified minimum at the verified fee cap for an available vault", () => {
  const vault = { locked: 22n, maxPrice: 1n, pending: 0n, minimum: 20n, verifiedFeeCap: 1n };
  expect(vaultSupportsSponsorship(vault)).toBe(true);
  expect(vaultSupportsSponsorship({ ...vault, minimum: null })).toBe(false);
  expect(vaultSupportsSponsorship({ ...vault, locked: 19n })).toBe(false);
  expect(vaultSupportsSponsorship({ ...vault, maxPrice: 2n })).toBe(false);
  expect(vaultSupportsSponsorship({ ...vault, pending: 1n })).toBe(false);
});

describe("wallet sessions", () => {
  let db: Awaited<ReturnType<typeof openTestDatabase>>;
  beforeEach(async () => { db = await openTestDatabase(); });
  afterEach(() => db.close());

  it("uses a signature for this challenge and consumes that challenge once", async () => {
    const now = Date.now();
    const { message } = await createChallenge(db, user.address, origin, now);
    const signature = await user.signMessage({ message });
    const token = await startSession(db, user.address, message, signature, origin, now + 1);
    expect(await sessionAddress(db, token, now + 2)).toBe(user.address);
    await expect(startSession(db, user.address, message, signature, origin, now + 3)).rejects.toThrow("expired or already used");
    expect(await sessionAddress(db, token, now + 2_000_000)).toBeNull();
  });

  it("binds the challenge to wallet, origin and expiration", async () => {
    const now = Date.now();
    const { message } = await createChallenge(db, user.address, origin, now);
    const signature = await user.signMessage({ message });
    await expect(startSession(db, operator.address, message, signature, origin, now + 1)).rejects.toThrow();
    await expect(startSession(db, user.address, message, signature, "https://other.example", now + 1)).rejects.toThrow();
    const wrongSignature = await operator.signMessage({ message });
    await expect(startSession(db, user.address, message, wrongSignature, origin, now + 1)).rejects.toThrow();
    await expect(startSession(db, user.address, message, signature, origin, now + 300_000)).rejects.toThrow();
  });

  it("allows only one session to redeem a challenge across concurrent clients", async () => {
    const now = Date.now();
    const { message } = await createChallenge(db, user.address, origin, now);
    const signature = await user.signMessage({ message });
    const other = await openTestDatabase(db.name);
    try {
      const results = await Promise.allSettled([db, other].map((client) =>
        startSession(client, user.address, message, signature, origin, now + 1),
      ));
      const accepted = results.filter((result) => result.status === "fulfilled");
      expect(accepted).toHaveLength(1);
      expect(results).toContainEqual({ status: "rejected", reason: expect.objectContaining({ code: "challenge_expired" }) });
      expect(await sessionAddress(other, accepted[0].value, now + 2)).toBe(user.address);
    } finally {
      await other.close();
    }
  });

  it("holds the challenge cap across concurrent clients and frees expired capacity", async () => {
    const now = Date.now();
    const other = await openTestDatabase(db.name);
    try {
      const results = await Promise.allSettled([db, other, db, other, db, other].map((client) =>
        createChallenge(client, user.address, origin, now),
      ));
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(5);
      expect(results).toContainEqual({ status: "rejected", reason: expect.objectContaining({ code: "challenge_limit" }) });
      await expect(createChallenge(db, user.address, origin, now + 300_000)).resolves.toMatchObject({ expiresAt: now + 600_000 });
    } finally {
      await other.close();
    }
  });

  it("holds the total challenge cap across different wallets", async () => {
    const now = Date.now();
    await db.collection("challenges").insertMany(Array.from({ length: 999 }, (_, index) => ({
      digest: hashText(`challenge ${index}`),
      wallet: `0x${String(Math.floor(index / 5) + 1).padStart(40, "0")}`,
      origin,
      expiry: new Date(now + 300_000),
    })));
    const other = await openTestDatabase(db.name);
    const newWallet = privateKeyToAccount(generatePrivateKey()).address;
    try {
      const results = await Promise.allSettled([
        createChallenge(db, user.address, origin, now),
        createChallenge(other, newWallet, origin, now),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results).toContainEqual({ status: "rejected", reason: expect.objectContaining({ code: "challenge_limit" }) });
    } finally {
      await other.close();
    }
  });
});

describe("request limits", () => {
  it("enforces a shared rate cap on simultaneous requests in a minute", async () => {
    const db = await openTestDatabase();
    const other = await openTestDatabase(db.name);
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const results = await Promise.allSettled([db, other, db, other, db, other].map((client) =>
        limitRequests(client, "challenge", "all", 3),
      ));
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(3);
      expect(results.filter((result) => result.status === "rejected")).toEqual(Array.from({ length: 3 }, () => ({
        status: "rejected", reason: expect.objectContaining({ code: "rate_limited" }),
      })));
      clock.mockReturnValue(now + 60_000);
      await expect(limitRequests(db, "challenge", "all", 3)).resolves.toBeUndefined();
    } finally {
      clock.mockRestore();
      await Promise.all([db.close(), other.close()]);
    }
  });
});

describe("activation sweep", () => {
  it("quotes and verifies a fixed-price 21,000-gas return of the rest of the grant", async () => {
    const sweep = buildSweep(operator.address, 10_000_000_000_000_000n, 1_000_000_000n, 0);
    expect(sweep).toEqual({ to: operator.address, valueWei: "9979000000000000", priceWei: "1000000000", gas: "21000", nonce: 0 });
    const raw = await user.signTransaction({
      chainId: 688689, type: "eip1559", nonce: 0, to: sweep.to,
      gas: 21000n, value: BigInt(sweep.valueWei), maxFeePerGas: 1_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n,
    });
    await expect(verifySweep(raw, user.address, sweep)).resolves.toMatch(/^0x[0-9a-f]{64}$/);
    await expect(verifySweep(raw, operator.address, sweep)).rejects.toThrow();
    await expect(verifySweep(raw, user.address, { ...sweep, valueWei: "0" })).rejects.toThrow();
  });

  it("refuses a grant too small to cover the pinned return fee", () => {
    expect(() => buildSweep(operator.address, 20_000_000_000_000n, 1_000_000_000n, 0)).toThrow();
  });
});

describe("fee attribution", () => {
  const approved: ReceiptObservation = {
    native: true, requestedSponsor: true, externalSponsor: false, approvalMatches: true, success: false,
    applicationEvent: false, approvalRequired: true,
    fee: 42n, senderPaidProven: false,
  };

  it("requires the entire block's locked-vault settlement for sponsor fees", () => {
    expect(reconcilesSponsor(1_000n, 948n, [approved, { ...approved, fee: 10n }], false)).toBe(true);
    expect(reconcilesSponsor(1_000n, 948n, [approved], false)).toBe(false);
    expect(reconcilesSponsor(1_000n, 958n, [approved], true)).toBe(false);
    expect(classifyReceipt(approved, true)).toEqual({ status: "failed", payer: "sponsor" });
    expect(classifyReceipt(approved, false)).toEqual({ status: "failed", payer: "unresolved" });
  });

  it("proves a sender-paid rejection independently of the named payer", () => {
    const rejected = { ...approved, approvalMatches: false, senderPaidProven: true };
    expect(classifyReceipt(rejected, false)).toEqual({ status: "rejected", payer: "sender" });
    expect(classifyReceipt({ ...rejected, senderPaidProven: false }, false)).toEqual({ status: "rejected", payer: "unresolved" });
  });

  it("checks the expected onboarding event before confirming success", () => {
    expect(classifyReceipt({ ...approved, success: true }, true)).toEqual({ status: "failed", payer: "sponsor" });
    expect(classifyReceipt({ ...approved, success: true, applicationEvent: true }, true)).toEqual({ status: "confirmed", payer: "sponsor" });
    expect(classifyReceipt({ ...approved, native: false, success: true, applicationEvent: true, approvalRequired: false }, true)).toEqual({ status: "confirmed", payer: "sender" });
  });
});
