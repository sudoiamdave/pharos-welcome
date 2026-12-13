import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  decodeFunctionData, encodeFunctionResult, getAddress, isAddressEqual, keccak256, numberToHex,
  parseEther, parseTransaction, recoverTransactionAddress, verifyTypedData, zeroAddress, type Abi, type Address,
  type Hex, type TransactionSerializedEIP1559,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { GET as cronGet } from "../src/app/api/cron/indexer/route";
import { actionFunctions, registryAbi, onboardingAbi, playgroundAbi, playgroundCall, sponsorAbi } from "../src/lib/contracts";
import { decodeSignedSponsoredTransaction, parseNativeFields, signSponsoredTransaction } from "../src/lib/native";
import { ATLANTIC_CHAIN_ID } from "../src/lib/network";
import { parseVoucherData, voucherTypedData } from "../src/lib/voucher";
import { runtime, type Runtime } from "../src/server/chain";
import { deployment, settings } from "../src/server/config";
import { closeDatabase } from "../src/server/db";
import { activationStatus, enroll, submitSweep, submitSweepHash } from "../src/server/enrollment";
import { runSync, transactionRecord } from "../src/server/indexer";
import { enrollPost } from "../src/server/routes";
import { createChallenge, sessionCookie, startSession } from "../src/server/session";
import { broadcast, prepare, walletStatus } from "../src/server/sponsorship";
import { openTestDatabase } from "./mongo-test";

vi.mock("next/server", async (original) => ({ ...await original<typeof import("next/server")>(), after: vi.fn() }));

const sponsor = getAddress("0x0000000000000000000000000000000000000061");
const onboarding = getAddress("0x0000000000000000000000000000000000000062");
const registry = getAddress("0x0000000000000000000000000000000000000063");
const playground = getAddress("0x0000000000000000000000000000000000000064");
const faucetSponsor = getAddress("0x0873e89858d3b08da1b7bd63a8846a12ffdb1356");
const fundKey = generatePrivateKey();
const quoteKey = generatePrivateKey();
const operator = privateKeyToAccount(fundKey);
const issuer = privateKeyToAccount(quoteKey);
const a = privateKeyToAccount(generatePrivateKey());
const b = privateKeyToAccount(generatePrivateKey());
const block = 100n;
const blockHash = keccak256("0x123456");
const price = 1_000_000_000n;
const firstInvite = "testing-only-fixture-invite-one";
const secondInvite = "testing-only-fixture-invite-two";
const grant = parseEther("0.01");

type Account = { active: boolean; balance: bigint; nonce: number; limit: number; used: number; registered: boolean; badge: boolean; tests: number };
type RpcCall = { id: number; method: string; params?: unknown[] };

class Fixture {
  accounts = new Map<Address, Account>();
  receipts = new Map<Hex, object>();
  transactions = new Map<Hex, object>();
  code = new Map<Address, Hex>();
  unavailableQuotas = new Set<Address>();
  submitted: Hex[] = [];
  included: Hex[] = [];
  demoBudget = parseEther("1");
  demoAllocated = 0n;
  pauseAfterAllocation?: (observed: Hex) => Promise<Hex>;
  fee = price;
  feeCap = price;
  locked = parseEther("25");
  paused = false;
  policyAllows = true;
  wrongChain = false;
  missingProof = false;
  send: "accept" | "uncertain" | "refused" | "busy" = "accept";

  account(address: Address) {
    const key = getAddress(address);
    const account = this.accounts.get(key) ?? {
      active: false, balance: 0n, nonce: 0, limit: 0, used: 0, registered: false, badge: false, tests: 0,
    };
    this.accounts.set(key, account);
    return account;
  }

  async transfer(raw: Hex) {
    this.submitted.push(raw);
    if (this.send === "uncertain") throw new Error("submission delivery uncertain");
    if (this.send === "refused") throw new Error("insufficient funds");
    if (this.send === "busy") throw new Error("temporarily rejected");
    const hash = keccak256(raw);
    if (this.receipts.has(hash) || raw.startsWith("0x53")) return hash;
    const serializedTransaction = raw as TransactionSerializedEIP1559;
    const tx = parseTransaction(serializedTransaction);
    const from = await recoverTransactionAddress({ serializedTransaction });
    this.transactions.set(hash, {
      hash, from, to: tx.to, input: tx.data ?? "0x", nonce: numberToHex(tx.nonce ?? 0),
      value: numberToHex(tx.value ?? 0n), type: "0x2", chainId: numberToHex(tx.chainId ?? ATLANTIC_CHAIN_ID),
      gas: numberToHex(tx.gas ?? 0n), maxFeePerGas: numberToHex(tx.maxFeePerGas ?? tx.gasPrice ?? 0n),
      maxPriorityFeePerGas: numberToHex(tx.maxPriorityFeePerGas ?? 0n), accessList: [],
    });
    const sender = this.account(from);
    if (tx.nonce !== sender.nonce || !tx.to) throw new Error("invalid fixture nonce");
    sender.nonce++;
    sender.balance -= (tx.value ?? 0n) + 21_000n * this.fee;
    if (isAddressEqual(tx.to, sponsor) && tx.data) {
      const call = decodeFunctionData({ abi: sponsorAbi, data: tx.data });
      if (call.functionName !== "enrollDemo") throw new Error("unexpected fixture call");
      this.account(call.args[0]).limit = 2;
    } else {
      const receiving = this.account(tx.to);
      receiving.active = true;
      receiving.balance += tx.value ?? 0n;
    }
    this.receipts.set(hash, { transactionHash: hash, blockHash, blockNumber: numberToHex(block), status: "0x1" });
    return hash;
  }

  async finalizeNativeRejection(raw: Hex) {
    const { hash, sender, fields } = await decodeSignedSponsoredTransaction(raw);
    this.receipts.set(hash, {
      hash, transactionHash: hash, blockHash, blockNumber: numberToHex(block),
      transactionIndex: numberToHex(this.included.length), from: sender, to: fields.to,
      input: fields.data, value: numberToHex(fields.value), nonce: numberToHex(fields.nonce),
      payer: fields.payer, type: "0x53", status: "0x0", logs: [],
      gasUsed: numberToHex(31_070), effectiveGasPrice: numberToHex(price),
    });
    this.included.push(hash);
  }

  contract(to: Address, data: Hex, from?: Address) {
    const abi: Abi = isAddressEqual(to, sponsor) || isAddressEqual(to, faucetSponsor)
      ? sponsorAbi : isAddressEqual(to, onboarding) ? onboardingAbi : isAddressEqual(to, playground) ? playgroundAbi : registryAbi;
    const { functionName, args } = decodeFunctionData({ abi, data });
    const address = args?.[0] as Address | undefined;
    if (functionName === "quotas" && address && this.unavailableQuotas.has(getAddress(address))) {
      throw new Error("Could not read the wallet quota");
    }
    const account = address && /^0x[0-9a-f]{40}$/i.test(address) ? this.account(address) : undefined;
    const result: Record<string, unknown> = {
      enroller: operator.address, issuer: issuer.address, owner: operator.address, nativeCaller: zeroAddress, paused: this.paused,
      demoBudgetWei: this.demoBudget, demoAllocatedWei: this.demoAllocated, demoWalletBudgetWei: 10n ** 15n,
      quotas: [account?.limit ?? 0, account?.used ?? 0, 10n ** 15n, 10n ** 15n, true],
      registered: account?.registered ?? false, hasBadge: account?.badge ?? false,
      onboarding, MAX_CALLS_PER_WALLET: 3, actionsUsed: account?.tests ?? 0,
      lockedBalanceOf: typeof address === "string" && /^0x[0-9a-f]{40}$/i.test(address) &&
        isAddressEqual(address, faucetSponsor) ? parseEther("1000") : this.locked,
      maxGasPriceOf: this.feeCap, withdrawalOf: [0n, 0n],
      rules: [150_000n, price, true], canPay: this.policyAllows, willPay: this.policyAllows,
    };
    if (functionName === "runTest" && from && this.account(from).tests >= 3) throw new Error("Test limit reached");
    if (functionName === "register" || functionName === "claimWelcomeBadge" || functionName === "runTest") return "0x";
    if (!(functionName in result)) throw new Error(`Unexpected fixture function ${functionName}`);
    return encodeFunctionResult({ abi, functionName, result: result[functionName] });
  }

  async request(req: RpcCall): Promise<unknown> {
    const arg = req.params?.[0] as Address;
    switch (req.method) {
      case "eth_chainId": return numberToHex(this.wrongChain ? 1 : ATLANTIC_CHAIN_ID);
      case "eth_getBlockByNumber": return { number: numberToHex(block), hash: blockHash, timestamp: numberToHex(Math.floor(Date.now() / 1000)), baseFeePerGas: numberToHex(this.fee), transactions: this.included };
      case "eth_getCode": return this.code.get(getAddress(arg)) ?? "0x";
      case "eth_getProof": return this.missingProof ? {} : { isExist: this.account(arg).active };
      case "eth_getBalance": return numberToHex(this.account(arg).balance);
      case "eth_getTransactionCount": return numberToHex(this.account(arg).nonce);
      case "eth_getTransactionReceipt": return this.receipts.get(arg) ?? null;
      case "eth_getTransactionByHash": return this.transactions.get(arg) ?? this.receipts.get(arg) ?? null;
      case "eth_getLogs": return [];
      case "eth_sendRawTransaction": return this.transfer(arg);
      case "eth_call": {
        const { to, data, from } = req.params?.[0] as { to: Address; data: Hex; from?: Address };
        const result = this.contract(to, data, from);
        if (isAddressEqual(to, sponsor) &&
            decodeFunctionData({ abi: sponsorAbi, data }).functionName === "demoAllocatedWei" && this.pauseAfterAllocation) {
          return this.pauseAfterAllocation(result);
        }
        return result;
      }
      default: throw new Error(`Unexpected fixture RPC method ${req.method}`);
    }
  }

  fetch = async (resource: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(resource, init);
    if (new URL(request.url).hostname !== "atlantic-fixture.invalid") throw new Error("Unexpected request outside the RPC fixture");
    const call = await request.json() as RpcCall;
    let reply: unknown;
    try {
      reply = { jsonrpc: "2.0", id: call.id, result: await this.request(call) };
    } catch (error) {
      reply = { jsonrpc: "2.0", id: call.id, error: { code: -32000, message: error instanceof Error ? error.message : "Fixture error" } };
    }
    return Response.json(reply);
  };
}

let fixture: Fixture;
let chain: Runtime;
let db: Awaited<ReturnType<typeof openTestDatabase>>;
let testNumber = 0;

beforeEach(async () => {
  fixture = new Fixture();
  fixture.account(operator.address).balance = parseEther("1");
  db = await openTestDatabase();
  const environment = {
    ATLANTIC_RPC_URL: `http://atlantic-fixture.invalid/${++testNumber}`,
    VERCEL: "",
    MONGODB_URI: process.env.TEST_MONGODB_URI,
    MONGODB_DB: db.name,
    WELCOME_SPONSOR_ADDRESS: sponsor,
    WELCOME_ONBOARDING_ADDRESS: onboarding,
    WELCOME_PLAYGROUND_ADDRESS: "",
    WELCOME_REGISTRY_ADDRESS: registry,
    WELCOME_DEPLOY_BLOCK: String(block),
    WELCOME_VAULT_MIN_WEI: String(parseEther("20")),
    WELCOME_VAULT_FEE_CAP_WEI: String(price),
    DEMO_ACTIVATION_GRANT_WEI: String(grant),
    DEMO_OPERATOR_PRIVATE_KEY: fundKey,
    VOUCHER_ISSUER_PRIVATE_KEY: quoteKey,
    DEMO_INVITES: `${firstInvite},${secondInvite}`,
  };
  for (const [key, value] of Object.entries(environment)) vi.stubEnv(key, value);
  vi.stubGlobal("fetch", fixture.fetch);
  chain = runtime(deployment(settings())!);
});

afterEach(async () => {
  await db.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function approve(account: typeof a = a) {
  Object.assign(fixture.account(account.address), { active: true, limit: 2 });
}

function usePublicWarmup() {
  vi.stubEnv("DEMO_FAUCET_WARMUP", "1");
  vi.stubEnv("DEMO_INVITES", "");
  chain = runtime(deployment(settings())!);
}

function activateWarmupWallets() {
  usePublicWarmup();
  fixture.account(a.address).active = true;
  fixture.account(b.address).active = true;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("configured native sponsorship (fixture RPC)", () => {
  it("unlocks the exact public test call after registration and reads the allowance from Atlantic", async () => {
    vi.stubEnv("WELCOME_PLAYGROUND_ADDRESS", playground);
    activateWarmupWallets();
    await expect(prepare(db, chain, a.address, "runTest")).rejects.toMatchObject({ code: "action_unavailable" });

    const account = fixture.account(a.address);
    account.registered = true;
    expect(await walletStatus(db, chain, a.address)).toMatchObject({
      eligibility: "eligible", balanceWei: "0", remaining: 0, playground: { used: 0, remaining: 3, limit: 3 },
    });
    await expect(prepare(db, chain, a.address, "register")).rejects.toMatchObject({ code: "action_unavailable" });
    const quote = await prepare(db, chain, a.address, "runTest");
    expect(quote.transaction).toMatchObject({ to: playground, data: playgroundCall.selector, value: "0", payer: faucetSponsor.toLowerCase(), payerData: "0x" });
    const raw = await signSponsoredTransaction(parseNativeFields(quote.transaction), a);
    account.nonce++;
    const stale = await prepare(db, chain, a.address, "runTest");
    const staleRaw = await signSponsoredTransaction(parseNativeFields(stale.transaction), a);
    const { hash } = await broadcast(db, chain, a.address, raw);
    expect(await transactionRecord(db, chain, hash)).toMatchObject({ action: "runTest", status: "pending" });
    await expect(prepare(db, chain, a.address, "runTest")).rejects.toMatchObject({ code: "transaction_in_progress" });

    account.tests = 3;
    await db.collection("operations").updateOne({ hash }, { $set: { status: "confirmed" } });
    await expect(broadcast(db, chain, a.address, staleRaw)).rejects.toMatchObject({ code: "preflight_failed" });
    await expect(broadcast(db, chain, a.address, raw)).resolves.toEqual({ hash });
    expect(fixture.submitted).toEqual([raw]);
    expect(await walletStatus(db, chain, a.address)).toMatchObject({ eligibility: "exhausted", playground: { remaining: 0 } });
    await expect(prepare(db, chain, a.address, "runTest")).rejects.toMatchObject({ code: "action_unavailable" });
    await expect(prepare(db, chain, b.address, "runTest")).rejects.toMatchObject({ code: "action_unavailable" });
  });

  it("honors independent quotes when two active warmup wallets have identical transaction fields", async () => {
    activateWarmupWallets();
    const [first, second] = await Promise.all([
      prepare(db, chain, a.address, "register"), prepare(db, chain, b.address, "register"),
    ]);
    expect(first.transaction).toEqual(second.transaction);
    const firstRaw = await signSponsoredTransaction(parseNativeFields(first.transaction), a);
    const secondRaw = await signSponsoredTransaction(parseNativeFields(second.transaction), b);
    expect(await broadcast(db, chain, a.address, firstRaw)).toEqual({ hash: keccak256(firstRaw) });
    expect(await broadcast(db, chain, b.address, secondRaw)).toEqual({ hash: keccak256(secondRaw) });
    expect(fixture.submitted).toEqual([firstRaw, secondRaw]);
  });

  it("admits only one pending public registration for a single wallet across database clients", async () => {
    activateWarmupWallets();
    const first = await prepare(db, chain, a.address, "register");
    fixture.account(a.address).nonce++;
    const second = await prepare(db, chain, a.address, "register");
    const firstRaw = await signSponsoredTransaction(parseNativeFields(first.transaction), a);
    const secondRaw = await signSponsoredTransaction(parseNativeFields(second.transaction), a);
    const other = await openTestDatabase(db.name);
    try {
      const results = await Promise.allSettled([broadcast(db, chain, a.address, firstRaw), broadcast(other, chain, a.address, secondRaw)]);
      expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
      expect(results).toContainEqual({ status: "rejected", reason: expect.objectContaining({ code: "transaction_in_progress" }) });
      expect(fixture.submitted).toHaveLength(1);
      await expect(broadcast(other, chain, a.address, fixture.submitted[0])).resolves.toEqual({ hash: keccak256(fixture.submitted[0]) });
      expect(fixture.submitted).toHaveLength(1);
    } finally {
      await other.close();
    }
  });

  it("resubmits the same warmup hash once after a definite RPC refusal and a renewed quote", async () => {
    activateWarmupWallets();
    const initial = await prepare(db, chain, a.address, "register");
    const raw = await signSponsoredTransaction(parseNativeFields(initial.transaction), a);
    const hash = keccak256(raw);
    fixture.send = "refused";
    await expect(broadcast(db, chain, a.address, raw)).rejects.toMatchObject({ code: "rpc_rejected" });
    expect(await transactionRecord(db, chain, hash)).toMatchObject({ status: "rejected" });
    fixture.send = "accept";
    await expect(broadcast(db, chain, a.address, raw)).rejects.toMatchObject({ code: "rpc_rejected" });
    const renewed = await prepare(db, chain, a.address, "register");
    expect(renewed.transaction).toEqual(initial.transaction);

    const other = await openTestDatabase(db.name);
    try {
      await expect(Promise.all([
        broadcast(db, chain, a.address, raw), broadcast(other, chain, a.address, raw),
      ])).resolves.toEqual([{ hash }, { hash }]);
    } finally {
      await other.close();
    }
    expect(fixture.submitted).toEqual([raw, raw]);
    expect(await transactionRecord(db, chain, hash)).toMatchObject({ status: "pending" });
  });

  it("stops repeated warmup refusals after two renewed attempts", async () => {
    activateWarmupWallets();
    fixture.send = "refused";
    for (let attempt = 0; attempt < 4; attempt++) {
      const quote = await prepare(db, chain, a.address, "register");
      const raw = await signSponsoredTransaction(parseNativeFields(quote.transaction), a);
      await expect(broadcast(db, chain, a.address, raw)).rejects.toMatchObject({ code: "rpc_rejected" });
    }
    expect(fixture.submitted).toHaveLength(3);
    expect(new Set(fixture.submitted).size).toBe(1);
  });

  it.each(["refused", "expired"])("recovers a warmup quote after a lost acknowledgment and a %s submission", async (outcome) => {
    activateWarmupWallets();
    const initial = await prepare(db, chain, a.address, "register");
    const raw = await signSponsoredTransaction(parseNativeFields(initial.transaction), a);
    const hash = keccak256(raw);
    fixture.send = "uncertain";
    expect(await broadcast(db, chain, a.address, raw)).toEqual({ hash });
    const past = Date.now() - 601_000;
    await db.collection("operations").updateOne({ hash }, { $set: {
      last_attempt: past, ...(outcome === "expired" ? { updated: past, expiry: Math.floor(past / 1000) } : {}),
    } });
    fixture.send = "refused";
    expect(await runSync(db, chain.config)).toBe("complete");
    expect(await transactionRecord(db, chain, hash)).toMatchObject({ status: "rejected", blockNumber: null });
    fixture.send = "accept";
    expect((await prepare(db, chain, a.address, "register")).transaction).toEqual(initial.transaction);
    expect(await broadcast(db, chain, a.address, raw)).toEqual({ hash });
    expect(fixture.submitted.every((attempt) => attempt === raw)).toBe(true);
  });

  it("reconciles a newly visible finalized rejection without resubmitting it", async () => {
    activateWarmupWallets();
    const quote = await prepare(db, chain, a.address, "register");
    const raw = await signSponsoredTransaction(parseNativeFields(quote.transaction), a);
    const hash = keccak256(raw);
    fixture.send = "refused";
    await expect(broadcast(db, chain, a.address, raw)).rejects.toMatchObject({ code: "rpc_rejected" });
    const renewed = await prepare(db, chain, a.address, "register");
    expect(renewed.transaction).toEqual(quote.transaction);
    await fixture.finalizeNativeRejection(raw);

    expect(await broadcast(db, chain, a.address, raw)).toEqual({ hash });
    expect(await runSync(db, chain.config)).toBe("complete");
    expect(await transactionRecord(db, chain, hash)).toMatchObject({ status: "rejected", blockNumber: String(block) });
    await expect(broadcast(db, chain, a.address, raw)).rejects.toMatchObject({ code: "rpc_rejected" });
    expect(fixture.submitted).toEqual([raw]);
  });

  it("activates a signed-in fresh wallet without an invite and quotes one zero-PHRS FaucetSponsor registration", async () => {
    vi.stubEnv("DEMO_ACTIVATION_GRANT_WEI", "");
    usePublicWarmup();
    fixture.locked = 0n;
    const account = fixture.account(a.address);

    expect(await walletStatus(db, chain, a.address)).toMatchObject({
      sponsorshipMode: "faucet-warmup", eligibility: "activation-required", remaining: 0,
    });
    await expect(prepare(db, chain, a.address, "register")).rejects.toMatchObject({ code: "action_unavailable" });
    const origin = "https://public-warmup.example";
    vi.stubEnv("APP_ORIGIN", origin);
    const { message } = await createChallenge(db, a.address, origin);
    const token = await startSession(db, a.address, message, await a.signMessage({ message }), origin);
    const request = (cookie: string) => new Request(`${origin}/api/enroll`, {
      method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: "{}",
    });
    try {
      expect((await enrollPost(request(""))).status).toBe(401);
      const response = await enrollPost(request(sessionCookie(token, origin).split(";")[0]));
      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({ phase: "funding" });
    } finally {
      await closeDatabase();
    }
    expect(await runSync(db, chain.config)).toBe("complete");
    expect(account.balance).toBe(parseEther("0.001"));
    const activation = await activationStatus(db, chain, a.address);
    expect(activation?.phase).toBe("sweep");
    const sweep = activation!.sweep!;
    const rawSweep = await a.signTransaction({
      type: "eip1559", chainId: ATLANTIC_CHAIN_ID, nonce: sweep.nonce, to: sweep.to,
      value: BigInt(sweep.valueWei), gas: BigInt(sweep.gas),
      maxFeePerGas: BigInt(sweep.priceWei), maxPriorityFeePerGas: BigInt(sweep.priceWei),
    });
    await submitSweep(db, chain, a.address, rawSweep);
    expect(await runSync(db, chain.config)).toBe("complete");
    expect(await runSync(db, chain.config)).toBe("complete");
    expect(await walletStatus(db, chain, a.address)).toMatchObject({
      balanceWei: "0", eligibility: "eligible", remaining: 1, limit: 1, used: 0,
      actions: [{ id: "register", eligible: true }, { id: "claimBadge", eligible: false }],
    });

    const quote = await prepare(db, chain, a.address, "register");
    expect(quote.transaction).toMatchObject({
      payer: faucetSponsor.toLowerCase(), payerData: "0x", to: onboarding, value: "0", data: actionFunctions.register.selector,
    });
    const raw = await signSponsoredTransaction(parseNativeFields(quote.transaction), a);
    const { hash } = await decodeSignedSponsoredTransaction(raw);
    fixture.send = "uncertain";
    expect(await broadcast(db, chain, a.address, raw)).toEqual({ hash });
    expect(await broadcast(db, chain, a.address, raw)).toEqual({ hash });
    expect(fixture.submitted).toHaveLength(3);
    expect(account.limit).toBe(0);
    expect(await transactionRecord(db, chain, hash)).toMatchObject({ status: "pending", payer: "unresolved" });

    fixture.send = "accept";
    const skew = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 13_000);
    try {
      expect(await runSync(db, chain.config)).toBe("complete");
      expect(fixture.submitted.slice(2)).toEqual([raw, raw]);
    } finally {
      skew.mockRestore();
    }
    account.registered = true;
    expect(await walletStatus(db, chain, a.address)).toMatchObject({ used: 1, remaining: 0, eligibility: "exhausted" });
  });

  it("offers registration to active wallets even without an activation operator or enrollment", async () => {
    vi.stubEnv("DEMO_OPERATOR_PRIVATE_KEY", "");
    usePublicWarmup();
    Object.assign(fixture.account(a.address), { active: true, balance: 1n });

    expect(await walletStatus(db, chain, a.address)).toMatchObject({ balanceWei: "1", eligibility: "eligible", remaining: 1 });
    expect((await prepare(db, chain, a.address, "register")).transaction.payer).toBe(faucetSponsor.toLowerCase());
    expect(await walletStatus(db, chain, b.address)).toMatchObject({
      eligibility: "unavailable", actions: [{ eligible: false, reason: expect.stringMatching(/activation/i) }, { eligible: false }],
    });
    expect(await db.collection("enrollment").countDocuments()).toBe(0);
    expect(fixture.submitted).toEqual([]);
  });

  it("accepts the browser-sent activation sweep by hash after validating the wallet transfer", async () => {
    usePublicWarmup();
    fixture.locked = 0n;
    expect(await enroll(db, chain, a.address)).toEqual({ phase: "funding" });
    expect(await runSync(db, chain.config)).toBe("complete");
    const activation = await activationStatus(db, chain, a.address);
    expect(activation).toMatchObject({ phase: "sweep" });
    const sweep = activation!.sweep!;
    const raw = await a.signTransaction({
      type: "eip1559", chainId: ATLANTIC_CHAIN_ID, nonce: sweep.nonce, to: sweep.to,
      value: BigInt(sweep.valueWei), gas: BigInt(sweep.gas),
      maxFeePerGas: BigInt(sweep.priceWei), maxPriorityFeePerGas: BigInt(sweep.priceWei),
    });
    // This is the browser wallet's eth_sendTransaction result: Atlantic now
    // exposes the exact transfer, but the server never sees its raw bytes.
    const hash = await fixture.transfer(raw);
    expect(await submitSweepHash(db, chain, a.address, hash)).toEqual({ hash });
    expect(await submitSweepHash(db, chain, a.address, hash)).toEqual({ hash });
    expect(await activationStatus(db, chain, a.address)).toMatchObject({ phase: "enrolling", sweepHash: hash });
    expect(await runSync(db, chain.config)).toBe("complete");
    expect(await activationStatus(db, chain, a.address)).toMatchObject({ phase: "complete", sweepHash: hash });
    expect(await walletStatus(db, chain, a.address)).toMatchObject({ balanceWei: "0", eligibility: "eligible" });
  });

  it("returns only the activation grant when the wallet already held extra PHRS", async () => {
    usePublicWarmup();
    fixture.locked = 0n;
    const extra = parseEther("0.05");
    expect(await enroll(db, chain, a.address)).toEqual({ phase: "funding" });
    expect(await runSync(db, chain.config)).toBe("complete");
    fixture.account(a.address).balance += extra;
    const activation = await activationStatus(db, chain, a.address);
    expect(activation).toMatchObject({ phase: "sweep" });
    const sweep = activation!.sweep!;
    expect(BigInt(sweep.valueWei)).toBe(grant - 21_000n * price);
    const raw = await a.signTransaction({
      type: "eip1559", chainId: ATLANTIC_CHAIN_ID, nonce: sweep.nonce, to: sweep.to,
      value: BigInt(sweep.valueWei), gas: BigInt(sweep.gas),
      maxFeePerGas: BigInt(sweep.priceWei), maxPriorityFeePerGas: BigInt(sweep.priceWei),
    });
    expect(await submitSweep(db, chain, a.address, raw)).toEqual({ hash: keccak256(raw) });
    expect(await runSync(db, chain.config)).toBe("complete");
    expect(await runSync(db, chain.config)).toBe("complete");
    expect(await activationStatus(db, chain, a.address)).toMatchObject({ phase: "complete" });
    expect(fixture.account(a.address)).toMatchObject({ balance: extra, nonce: 1 });
    expect(await walletStatus(db, chain, a.address)).toMatchObject({
      balanceWei: String(extra), eligibility: "eligible", remaining: 1,
    });
  });

  it("reserves one public grant concurrently and frees the reservation once its transfer is reflected in the balance", async () => {
    usePublicWarmup();
    const grantWithFee = grant + 2n * 21_000n * price;
    const operatorAccount = fixture.account(operator.address);
    operatorAccount.balance = grantWithFee;
    const other = await openTestDatabase(db.name);
    try {
      const results = await Promise.allSettled([enroll(db, chain, a.address), enroll(other, chain, b.address)]);
      expect(results).toContainEqual({ status: "fulfilled", value: { phase: "funding" } });
      expect(results).toContainEqual({ status: "rejected", reason: expect.objectContaining({ code: "activation_funds" }) });
      const [funded, waiting] = results[0].status === "fulfilled" ? [a, b] : [b, a];
      expect(await runSync(db, chain.config)).toBe("complete");
      expect(fixture.submitted).toHaveLength(1);
      expect(await activationStatus(db, chain, funded.address)).toMatchObject({ phase: "sweep" });
      expect(await walletStatus(other, chain, waiting.address)).toMatchObject({ eligibility: "unavailable" });

      operatorAccount.balance = grantWithFee;
      await expect(enroll(other, chain, waiting.address)).resolves.toEqual({ phase: "funding" });
      expect(await runSync(db, chain.config)).toBe("complete");
      expect(fixture.submitted).toHaveLength(2);
    } finally {
      await other.close();
    }
  });

  it("skips a pending public grant if the wallet activates before the funding worker signs", async () => {
    usePublicWarmup();
    expect(await enroll(db, chain, a.address)).toEqual({ phase: "funding" });
    Object.assign(fixture.account(a.address), { active: true, balance: 1n });

    expect(await runSync(db, chain.config)).toBe("complete");
    expect(fixture.submitted).toEqual([]);
    expect(await walletStatus(db, chain, a.address)).toMatchObject({ eligibility: "eligible", remaining: 1 });
  });

  it("allows independent activation after a prior public grant was definitively refused", async () => {
    usePublicWarmup();
    expect(await enroll(db, chain, a.address)).toEqual({ phase: "funding" });
    fixture.send = "refused";
    expect(await runSync(db, chain.config)).toBe("complete");
    expect(await activationStatus(db, chain, a.address)).toMatchObject({ phase: "failed" });
    Object.assign(fixture.account(a.address), { active: true, balance: 1n });

    expect(await walletStatus(db, chain, a.address)).toMatchObject({ eligibility: "eligible", remaining: 1 });
    expect((await prepare(db, chain, a.address, "register")).transaction.payer).toBe(faucetSponsor.toLowerCase());
  });

  it("keeps a queued activation recoverable when the node is temporarily busy", async () => {
    usePublicWarmup();
    expect(await enroll(db, chain, a.address)).toEqual({ phase: "funding" });
    fixture.send = "busy";
    await runSync(db, chain.config);
    const pending = await activationStatus(db, chain, a.address);
    expect(pending).toMatchObject({ phase: "funding" });
    fixture.send = "accept";
    await runSync(db, chain.config);
    expect(await activationStatus(db, chain, a.address)).toMatchObject({ phase: "sweep", fundingHash: pending?.fundingHash });
    expect(fixture.submitted).toHaveLength(2);
    expect(fixture.submitted[0]).toBe(fixture.submitted[1]);
  });

  it.each(["transactionHash", "blockHash"] as const)("waits for a matching activation receipt when %s differs", async (field) => {
    usePublicWarmup();
    await enroll(db, chain, a.address);
    await runSync(db, chain.config);
    const hash = keccak256(fixture.submitted[0]);
    const receipt = fixture.receipts.get(hash)!;
    fixture.receipts.set(hash, { ...receipt, [field]: keccak256("0x00") });
    await expect(activationStatus(db, chain, a.address)).rejects.toMatchObject({ code: "activation_receipt_unavailable" });
    fixture.receipts.set(hash, receipt);
    await expect(activationStatus(db, chain, a.address)).resolves.toMatchObject({ phase: "sweep", fundingHash: hash });
  });

  it("reports an unfunded vault before prompting new wallets to activate or use an invite", async () => {
    fixture.locked = 0n;
    fixture.account(b.address).active = true;
    for (const wallet of [a, b]) {
      const status = await walletStatus(db, chain, wallet.address);
      expect(status.eligibility).toBe("unavailable");
      expect(status.actions.every(({ eligible }) => !eligible)).toBe(true);
    }
  });

  it("prepares a voucher for a zero-PHRS wallet and submits only the exact signed quote", async () => {
    approve();
    const status = await walletStatus(db, chain, a.address);
    expect(status).toMatchObject({
      eligibility: "eligible", balanceWei: "0", remaining: 2, actions: [
        { id: "register", eligible: true }, { id: "claimBadge", eligible: false },
      ],
    });
    const quote = await prepare(db, chain, a.address, "register");
    const fields = parseNativeFields(quote.transaction);
    const authorization = parseVoucherData(fields.payerData);
    expect(authorization.expiry).toBe(BigInt(quote.expiresAt));
    expect(await verifyTypedData({ ...voucherTypedData(fields, a.address, authorization.expiry), address: issuer.address, signature: authorization.signature })).toBe(true);
    const wrongQuote = await signSponsoredTransaction({ ...fields, gasLimit: fields.gasLimit - 1n }, a);
    await expect(broadcast(db, chain, a.address, wrongQuote)).rejects.toMatchObject({ code: "quote_expired" });
    const raw = await signSponsoredTransaction(fields, a);
    await expect(broadcast(db, chain, b.address, raw)).rejects.toMatchObject({ code: "transaction_mismatch" });
    const { hash, sender } = await decodeSignedSponsoredTransaction(raw);
    expect(sender).toBe(a.address);
    expect(await broadcast(db, chain, a.address, raw)).toEqual({ hash });
    expect(await broadcast(db, chain, a.address, raw)).toEqual({ hash });
    expect(fixture.submitted).toEqual([raw]);
    expect(await transactionRecord(db, chain, hash)).toMatchObject({ action: "register", status: "pending", payer: "unresolved", blockNumber: null });
  });

  it("reserves a wallet nonce once across clients and accepts a repeat of the submitted hash", async () => {
    approve();
    const first = await prepare(db, chain, a.address, "register");
    const realTime = Date.now();
    const time = vi.spyOn(Date, "now").mockReturnValue(realTime + 2_000);
    let second;
    try {
      second = await prepare(db, chain, a.address, "register");
    } finally {
      time.mockRestore();
    }
    const [raw, competingRaw] = await Promise.all([
      signSponsoredTransaction(parseNativeFields(first.transaction), a),
      signSponsoredTransaction(parseNativeFields(second.transaction), a),
    ]);
    expect(raw).not.toBe(competingRaw);
    const other = await openTestDatabase(db.name);
    try {
      const results = await Promise.allSettled([broadcast(db, chain, a.address, raw), broadcast(other, chain, a.address, competingRaw)]);
      expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
      expect(results).toContainEqual({ status: "rejected", reason: expect.objectContaining({ code: "transaction_in_progress" }) });
      expect(fixture.submitted).toHaveLength(1);
      const accepted = fixture.submitted[0];
      expect(await broadcast(other, chain, a.address, accepted)).toEqual({ hash: keccak256(accepted) });
      expect(fixture.submitted).toEqual([accepted]);
    } finally {
      await other.close();
    }
  });

  it("accepts concurrent repeats of the same signed transaction across database clients", async () => {
    approve();
    const quote = await prepare(db, chain, a.address, "register");
    const raw = await signSponsoredTransaction(parseNativeFields(quote.transaction), a);
    const hash = keccak256(raw);
    const other = await openTestDatabase(db.name);
    try {
      expect(await Promise.all([broadcast(db, chain, a.address, raw), broadcast(other, chain, a.address, raw)]))
        .toEqual([{ hash }, { hash }]);
      expect(fixture.submitted).toEqual([raw]);
    } finally {
      await other.close();
    }
  });

  it("requires Atlantic's proof field and the verified vault cap before issuing any quote", async () => {
    approve();
    fixture.wrongChain = true;
    await expect(walletStatus(db, chain, a.address)).rejects.toMatchObject({ code: "wrong_rpc_chain" });
    fixture.wrongChain = false;
    fixture.missingProof = true;
    await expect(walletStatus(db, chain, a.address)).rejects.toMatchObject({ code: "proof_unsupported" });
    fixture.missingProof = false;
    fixture.feeCap = price * 2n;
    expect(await walletStatus(db, chain, a.address)).toMatchObject({ eligibility: "unavailable" });
    fixture.feeCap = price;
    fixture.paused = true;
    expect(await walletStatus(db, chain, a.address)).toMatchObject({ eligibility: "unavailable" });
    fixture.paused = false;
    fixture.fee = price * 2n;
    await expect(prepare(db, chain, a.address, "register")).rejects.toMatchObject({ code: "action_unavailable" });
    await expect(broadcast(db, chain, a.address, "0x02")).rejects.toMatchObject({ code: "invalid_transaction" });
    expect(fixture.submitted).toEqual([]);
  });

  it("reports quota, policy and RPC rejection without treating them as confirmations", async () => {
    approve();
    fixture.account(a.address).registered = true;
    await expect(prepare(db, chain, a.address, "register")).rejects.toMatchObject({ code: "action_unavailable" });
    fixture.policyAllows = false;
    await expect(prepare(db, chain, a.address, "claimBadge")).rejects.toMatchObject({ code: "policy_rejected" });
    fixture.policyAllows = true;
    const quote = await prepare(db, chain, a.address, "claimBadge");
    const raw = await signSponsoredTransaction(parseNativeFields(quote.transaction), a);
    fixture.send = "refused";
    await expect(broadcast(db, chain, a.address, raw)).rejects.toMatchObject({ code: "rpc_rejected" });
    await expect(broadcast(db, chain, a.address, raw)).rejects.toMatchObject({ code: "rpc_rejected" });
    expect(fixture.submitted).toEqual([raw]);
    expect(await transactionRecord(db, chain, keccak256(raw))).toMatchObject({ action: "claimBadge", status: "rejected", blockNumber: null });
    fixture.account(a.address).used = 2;
    expect(await walletStatus(db, chain, a.address)).toMatchObject({ remaining: 0, eligibility: "exhausted" });
    expect(await walletStatus(db, chain, b.address)).toMatchObject({ eligibility: "activation-required" });
    fixture.account(b.address).active = true;
    expect(await walletStatus(db, chain, b.address)).toMatchObject({ eligibility: "invite-required" });
    fixture.account(a.address).used = 0;
    fixture.locked = parseEther("1");
    expect(await walletStatus(db, chain, a.address)).toMatchObject({ eligibility: "unavailable" });
  });
});

describe("configured activation (fixture RPC)", () => {
  it("keeps the invite available and avoids funding or enrollment when the vault is unavailable", async () => {
    fixture.locked = 0n;
    fixture.account(b.address).active = true;
    await expect(enroll(db, chain, a.address, firstInvite)).rejects.toMatchObject({ code: "sponsor_unavailable" });
    await expect(enroll(db, chain, b.address, firstInvite)).rejects.toMatchObject({ code: "sponsor_unavailable" });
    expect(await activationStatus(db, chain, a.address)).toBeUndefined();
    expect(await activationStatus(db, chain, b.address)).toBeUndefined();
    await runSync(db, chain.config);
    expect(fixture.submitted).toEqual([]);

    fixture.locked = parseEther("25");
    await expect(enroll(db, chain, a.address, firstInvite)).resolves.toEqual({ phase: "funding" });
  });

  it("processes an existing enrollment through the authorized cron route", async () => {
    const key = "indexer-fixture-token";
    vi.stubEnv("CRON_SECRET", key);
    await enroll(db, chain, a.address, firstInvite);
    try {
      const response = await cronGet(new Request("http://localhost/api/cron/indexer", {
        headers: { authorization: `Bearer ${key}` },
      }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: "complete" });
      expect(fixture.account(a.address)).toMatchObject({ active: true, balance: grant, limit: 0 });
      expect(await activationStatus(db, chain, a.address)).toMatchObject({ phase: "sweep" });
    } finally {
      await closeDatabase();
    }
  });

  it("keeps an enrolled slot reserved against a concurrent request with an older allocation observation", async () => {
    fixture.demoBudget = 10n ** 15n;
    fixture.account(a.address).active = true;
    await enroll(db, chain, a.address, firstInvite);
    const other = await openTestDatabase(db.name);
    const observed = deferred();
    const resume = deferred();
    fixture.pauseAfterAllocation = async (value) => {
      observed.resolve();
      await resume.promise;
      return value;
    };
    const contender = enroll(other, chain, b.address, secondInvite);
    try {
      await observed.promise;
      await runSync(db, chain.config);
      await runSync(db, chain.config);
      fixture.demoAllocated = fixture.demoBudget;
      expect(await activationStatus(db, chain, a.address)).toMatchObject({ phase: "complete" });
      resume.resolve();
      await expect(contender).rejects.toMatchObject({ code: "demo_capacity" });
    } finally {
      resume.resolve();
      await contender.catch(() => {});
      await other.close();
    }
  });

  it("reserves the last enrollment slot once across database clients", async () => {
    fixture.demoBudget = 10n ** 15n;
    fixture.account(a.address).active = true;
    fixture.account(b.address).active = true;
    const other = await openTestDatabase(db.name);
    try {
      const results = await Promise.allSettled([
        enroll(db, chain, a.address, firstInvite),
        enroll(other, chain, b.address, secondInvite),
      ]);
      expect(results).toContainEqual({ status: "fulfilled", value: { phase: "enrolling" } });
      expect(results).toContainEqual({ status: "rejected", reason: expect.objectContaining({ code: "demo_capacity" }) });
    } finally {
      await other.close();
    }
  });

  it("retries a wallet with an unavailable quota while progressing later enrollments", async () => {
    fixture.account(a.address).active = true;
    fixture.account(b.address).active = true;
    await enroll(db, chain, a.address, firstInvite);
    await enroll(db, chain, b.address, secondInvite);
    fixture.unavailableQuotas.add(a.address);

    expect(await runSync(db, chain.config)).toBe("retry");
    expect(fixture.account(b.address).limit).toBe(2);
    expect(await runSync(db, chain.config)).toBe("retry");
    expect(await activationStatus(db, chain, b.address)).toMatchObject({ phase: "complete" });
    expect(await activationStatus(db, chain, a.address)).toMatchObject({ phase: "enrolling" });

    fixture.unavailableQuotas.delete(a.address);
    await runSync(db, chain.config);
    await runSync(db, chain.config);
    expect(await activationStatus(db, chain, a.address)).toMatchObject({ phase: "complete" });
  });

  it("recovers the same operator transaction after a database reconnect and enrolls only after a zero-balance sweep", async () => {
    expect(await enroll(db, chain, a.address, firstInvite)).toEqual({ phase: "funding" });
    await expect(enroll(db, chain, a.address, firstInvite)).resolves.toMatchObject({ phase: "enrolling" });
    await expect(enroll(db, chain, b.address, firstInvite)).rejects.toMatchObject({ code: "invite_used" });
    fixture.send = "uncertain";
    await runSync(db, chain.config);
    const [fundingRaw] = fixture.submitted;
    const fundingHash = keccak256(fundingRaw);
    expect(await activationStatus(db, chain, a.address)).toEqual({ phase: "funding", fundingHash, enrollmentHash: undefined });
    await db.close();
    db = await openTestDatabase(db.name);
    fixture.send = "accept";
    await runSync(db, chain.config);
    expect(fixture.submitted).toEqual([fundingRaw, fundingRaw]);
    expect(fixture.account(a.address)).toMatchObject({ active: true, balance: grant, nonce: 0, limit: 0 });
    fixture.locked = 0n;
    const activation = await activationStatus(db, chain, a.address);
    expect(activation).toMatchObject({ phase: "sweep", fundingHash });
    expect(await walletStatus(db, chain, a.address)).toMatchObject({ eligibility: "activation-required", activation: { phase: "sweep" } });
    const quote = activation!.sweep!;
    const sweep = {
      type: "eip1559" as const, chainId: ATLANTIC_CHAIN_ID, nonce: quote.nonce, gas: BigInt(quote.gas),
      maxFeePerGas: BigInt(quote.priceWei), maxPriorityFeePerGas: BigInt(quote.priceWei), value: BigInt(quote.valueWei),
    };
    const wrong = await a.signTransaction({ ...sweep, to: b.address });
    await expect(submitSweep(db, chain, a.address, wrong)).rejects.toMatchObject({ code: "invalid_sweep" });
    fixture.fee = price * 2n;
    const staleRaw = await a.signTransaction({ ...sweep, to: quote.to });
    await expect(submitSweep(db, chain, a.address, staleRaw)).rejects.toMatchObject({ code: "activation_fee_changed" });
    fixture.fee = price;
    await activationStatus(db, chain, a.address);
    const sweepHash = keccak256(staleRaw);
    expect(await submitSweep(db, chain, a.address, staleRaw)).toEqual({ hash: sweepHash });
    expect(await submitSweep(db, chain, a.address, staleRaw)).toEqual({ hash: sweepHash });
    expect(await activationStatus(db, chain, a.address)).toMatchObject({ phase: "confirming", sweepHash });
    await runSync(db, chain.config);
    expect(fixture.account(a.address)).toMatchObject({ active: true, balance: 0n, nonce: 1, limit: 0 });
    fixture.locked = parseEther("25");
    await runSync(db, chain.config);
    await runSync(db, chain.config);
    expect(await activationStatus(db, chain, a.address)).toMatchObject({ phase: "complete", fundingHash, sweepHash });
    expect(fixture.account(a.address)).toMatchObject({ balance: 0n, limit: 2 });
    expect(fixture.submitted.filter((raw) => raw === staleRaw)).toHaveLength(1);
  });

  it("rejects an activation grant below the fee before consuming the invite", async () => {
    await expect(enroll(db, chain, a.address, "invalid invite")).rejects.toMatchObject({ code: "invalid_invite" });
    vi.stubEnv("DEMO_ACTIVATION_GRANT_WEI", "1");
    const short = runtime(deployment(settings())!);
    await expect(enroll(db, short, a.address, firstInvite)).rejects.toMatchObject({ code: "invalid_grant" });
    expect(await activationStatus(db, chain, a.address)).toBeUndefined();
    expect(fixture.submitted).toEqual([]);
    await expect(enroll(db, chain, b.address, firstInvite)).resolves.toEqual({ phase: "funding" });
  });

  it("leaves invites available when the signer has code or the fee cannot be quoted", async () => {
    fixture.code.set(a.address, "0x01");
    await expect(enroll(db, chain, a.address, firstInvite)).rejects.toMatchObject({ code: "unsupported_wallet" });
    fixture.code.delete(a.address);
    fixture.code.set(operator.address, "0x01");
    await expect(enroll(db, chain, a.address, firstInvite)).rejects.toMatchObject({ code: "operator_unavailable" });
    fixture.code.delete(operator.address);
    fixture.fee = 0n;
    await expect(enroll(db, chain, a.address, firstInvite)).rejects.toMatchObject({ code: "fee_unavailable" });
    fixture.fee = price;
    expect(await activationStatus(db, chain, a.address)).toBeUndefined();
    expect(await enroll(db, chain, a.address, firstInvite)).toEqual({ phase: "funding" });
  });

  it("releases an operator nonce after a definite refusal and still enrolls an existing wallet", async () => {
    await enroll(db, chain, a.address, firstInvite);
    fixture.send = "refused";
    await runSync(db, chain.config);
    expect(await activationStatus(db, chain, a.address)).toMatchObject({ phase: "failed" });
    fixture.send = "accept";
    fixture.account(b.address).active = true;
    expect(await enroll(db, chain, b.address, secondInvite)).toEqual({ phase: "enrolling" });
    await runSync(db, chain.config);
    await runSync(db, chain.config);
    expect(await activationStatus(db, chain, b.address)).toMatchObject({ phase: "complete" });
    expect(fixture.account(b.address)).toMatchObject({ balance: 0n, limit: 2 });
    expect(fixture.submitted).toHaveLength(2);
  });
});
