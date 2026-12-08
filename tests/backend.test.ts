import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { openDatabase } from "../src/server/db";
import { createChallenge, sessionAddress, startSession } from "../src/server/session";
import { buildSweep, verifySweep } from "../src/server/activation-quote";
import { classifyReceipt, reconcilesSponsor, type ReceiptObservation } from "../src/server/settlement";
import { vaultSupportsSponsorship } from "../src/server/sponsorship";

const origin = "http://localhost:3000";
const user = privateKeyToAccount(generatePrivateKey());
const operator = privateKeyToAccount(generatePrivateKey());

it("requires the verified minimum at the verified fee cap for an available vault", () => {
  const vault = { locked: 22n, maxPrice: 1n, pending: 0n, minimum: 20n, verifiedFeeCap: 1n };
  expect(vaultSupportsSponsorship(vault)).toBe(true);
  expect(vaultSupportsSponsorship({ ...vault, minimum: null })).toBe(false);
  expect(vaultSupportsSponsorship({ ...vault, locked: 19n })).toBe(false);
  expect(vaultSupportsSponsorship({ ...vault, maxPrice: 2n })).toBe(false);
  expect(vaultSupportsSponsorship({ ...vault, pending: 1n })).toBe(false);
});

describe("wallet sessions", () => {
  let db: ReturnType<typeof openDatabase>;
  beforeEach(() => { db = openDatabase(":memory:"); });
  afterEach(() => db.close());

  it("uses a signature for this challenge and consumes that challenge once", async () => {
    const { message } = createChallenge(db, user.address, origin, 1_000);
    const signature = await user.signMessage({ message });
    const token = await startSession(db, user.address, message, signature, origin, 1_001);
    expect(sessionAddress(db, token, 1_002)).toBe(user.address);
    await expect(startSession(db, user.address, message, signature, origin, 1_003)).rejects.toThrow("expired or already used");
    expect(sessionAddress(db, token, 2_000_000)).toBeNull();
  });

  it("binds the challenge to wallet, origin and expiration", async () => {
    const { message } = createChallenge(db, user.address, origin, 1_000);
    const signature = await user.signMessage({ message });
    await expect(startSession(db, operator.address, message, signature, origin, 1_001)).rejects.toThrow();
    await expect(startSession(db, user.address, message, signature, "https://other.example", 1_001)).rejects.toThrow();
    const wrongSignature = await operator.signMessage({ message });
    await expect(startSession(db, user.address, message, wrongSignature, origin, 1_001)).rejects.toThrow();
    await expect(startSession(db, user.address, message, signature, origin, 1_000_000)).rejects.toThrow();
  });

  it("bounds how many unused challenges one wallet can create", () => {
    for (let n = 0; n < 5; n++) createChallenge(db, user.address, origin, 1_000);
    expect(() => createChallenge(db, user.address, origin, 1_000)).toThrow("Too many");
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
