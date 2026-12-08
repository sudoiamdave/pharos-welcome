import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  decodeFunctionData, encodeFunctionResult, getAddress, isAddressEqual, keccak256, numberToHex,
  parseEther, parseTransaction, recoverTransactionAddress, verifyTypedData, zeroAddress, type Abi, type Address,
  type Hex, type TransactionSerializedEIP1559,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { registryAbi, onboardingAbi, sponsorAbi } from "../src/lib/contracts";
import { decodeSignedSponsoredTransaction, parseNativeFields, signSponsoredTransaction } from "../src/lib/native";
import { ATLANTIC_CHAIN_ID } from "../src/lib/network";
import { parseVoucherData, voucherTypedData } from "../src/lib/voucher";
import { runtime, type Runtime } from "../src/server/chain";
import { deployment, settings } from "../src/server/config";
import { openDatabase } from "../src/server/db";
import { activationStatus, advanceEnrollments, enroll, submitSweep } from "../src/server/enrollment";
import { transactionRecord } from "../src/server/indexer";
import { broadcast, prepare, walletStatus } from "../src/server/sponsorship";

vi.mock("../src/server/indexer", async (original) => ({
  ...await original<typeof import("../src/server/indexer")>(), scheduleSync: vi.fn(),
}));

const sponsor = getAddress("0x0000000000000000000000000000000000000061");
const onboarding = getAddress("0x0000000000000000000000000000000000000062");
const registry = getAddress("0x0000000000000000000000000000000000000063");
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

type Account = { active: boolean; balance: bigint; nonce: number; limit: number; used: number; registered: boolean; badge: boolean };
type RpcCall = { id: number; method: string; params?: unknown[] };

class Fixture {
  accounts = new Map<Address, Account>();
  receipts = new Map<Hex, object>();
  code = new Map<Address, Hex>();
  submitted: Hex[] = [];
  fee = price;
  feeCap = price;
  locked = parseEther("25");
  paused = false;
  policyAllows = true;
  wrongChain = false;
  missingProof = false;
  send: "accept" | "uncertain" | "refused" = "accept";

  account(address: Address) {
    const key = getAddress(address);
    const account = this.accounts.get(key) ?? {
      active: false, balance: 0n, nonce: 0, limit: 0, used: 0, registered: false, badge: false,
    };
    this.accounts.set(key, account);
    return account;
  }

  async transfer(raw: Hex) {
    this.submitted.push(raw);
    if (this.send === "uncertain") throw new Error("submission delivery uncertain");
    if (this.send === "refused") throw new Error("insufficient funds");
    const hash = keccak256(raw);
    if (this.receipts.has(hash) || raw.startsWith("0x53")) return hash;
    const serializedTransaction = raw as TransactionSerializedEIP1559;
    const tx = parseTransaction(serializedTransaction);
    const from = await recoverTransactionAddress({ serializedTransaction });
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

  contract(to: Address, data: Hex) {
    const abi: Abi = isAddressEqual(to, sponsor) ? sponsorAbi : isAddressEqual(to, onboarding) ? onboardingAbi : registryAbi;
    const { functionName, args } = decodeFunctionData({ abi, data });
    const address = args?.[0] as Address | undefined;
    const account = address && /^0x[0-9a-f]{40}$/i.test(address) ? this.account(address) : undefined;
    const result: Record<string, unknown> = {
      enroller: operator.address, issuer: issuer.address, owner: operator.address, nativeCaller: zeroAddress, paused: this.paused,
      demoBudgetWei: parseEther("1"), demoAllocatedWei: 0n, demoWalletBudgetWei: 10n ** 15n,
      quotas: [account?.limit ?? 0, account?.used ?? 0, 10n ** 15n, 10n ** 15n, true],
      registered: account?.registered ?? false, hasBadge: account?.badge ?? false,
      lockedBalanceOf: this.locked, maxGasPriceOf: this.feeCap, withdrawalOf: [0n, 0n],
      rules: [150_000n, price, true], canPay: this.policyAllows,
    };
    if (functionName === "register" || functionName === "claimWelcomeBadge") return "0x";
    if (!(functionName in result)) throw new Error(`Unexpected fixture function ${functionName}`);
    return encodeFunctionResult({ abi, functionName, result: result[functionName] });
  }

  async request(req: RpcCall): Promise<unknown> {
    const arg = req.params?.[0] as Address;
    switch (req.method) {
      case "eth_chainId": return numberToHex(this.wrongChain ? 1 : ATLANTIC_CHAIN_ID);
      case "eth_getBlockByNumber": return { number: numberToHex(block), hash: blockHash, timestamp: numberToHex(Math.floor(Date.now() / 1000)), baseFeePerGas: numberToHex(this.fee), transactions: [] };
      case "eth_getCode": return this.code.get(getAddress(arg)) ?? "0x";
      case "eth_getProof": return this.missingProof ? {} : { isExist: this.account(arg).active };
      case "eth_getBalance": return numberToHex(this.account(arg).balance);
      case "eth_getTransactionCount": return numberToHex(this.account(arg).nonce);
      case "eth_getTransactionReceipt": return this.receipts.get(arg) ?? null;
      case "eth_getTransactionByHash": return this.receipts.get(arg) ?? null;
      case "eth_sendRawTransaction": return this.transfer(arg);
      case "eth_call": {
        const { to, data } = req.params?.[0] as { to: Address; data: Hex };
        return this.contract(to, data);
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
let directory: string;
let path: string;
let db: ReturnType<typeof openDatabase>;
let testNumber = 0;

beforeEach(() => {
  fixture = new Fixture();
  fixture.account(operator.address).balance = parseEther("1");
  directory = mkdtempSync(join(tmpdir(), "welcome-backend-"));
  path = join(directory, "welcome.sqlite");
  db = openDatabase(path);
  const environment = {
    ATLANTIC_RPC_URL: `http://atlantic-fixture.invalid/${++testNumber}`,
    WELCOME_DB_PATH: path,
    WELCOME_SPONSOR_ADDRESS: sponsor,
    WELCOME_ONBOARDING_ADDRESS: onboarding,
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

afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function approve(account: typeof a = a) {
  Object.assign(fixture.account(account.address), { active: true, limit: 2 });
}

describe("configured native sponsorship (fixture RPC)", () => {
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
    expect(transactionRecord(db, chain, hash)).toMatchObject({ action: "register", status: "pending", payer: "unresolved", blockNumber: null });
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
    expect(transactionRecord(db, chain, keccak256(raw))).toMatchObject({ action: "claimBadge", status: "rejected", blockNumber: null });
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
  it("recovers the same operator transaction after reopening SQLite and enrolls only after a zero-balance sweep", async () => {
    expect(await enroll(db, chain, a.address, firstInvite)).toEqual({ phase: "funding" });
    await expect(enroll(db, chain, a.address, firstInvite)).resolves.toMatchObject({ phase: "enrolling" });
    await expect(enroll(db, chain, b.address, firstInvite)).rejects.toMatchObject({ code: "invite_used" });
    fixture.send = "uncertain";
    await advanceEnrollments(db, chain, block);
    const [fundingRaw] = fixture.submitted;
    const fundingHash = keccak256(fundingRaw);
    expect(await activationStatus(db, chain, a.address)).toEqual({ phase: "funding", fundingHash, enrollmentHash: undefined });
    db.close();
    db = openDatabase(path);
    fixture.send = "accept";
    await advanceEnrollments(db, chain, block);
    expect(fixture.submitted).toEqual([fundingRaw, fundingRaw]);
    expect(fixture.account(a.address)).toMatchObject({ active: true, balance: grant, nonce: 0, limit: 0 });
    const activation = await activationStatus(db, chain, a.address);
    expect(activation).toMatchObject({ phase: "sweep", fundingHash });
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
    await advanceEnrollments(db, chain, block);
    expect(fixture.account(a.address)).toMatchObject({ active: true, balance: 0n, nonce: 1, limit: 0 });
    await advanceEnrollments(db, chain, block);
    await advanceEnrollments(db, chain, block);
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
    await advanceEnrollments(db, chain, block);
    expect(await activationStatus(db, chain, a.address)).toMatchObject({ phase: "failed" });
    fixture.send = "accept";
    fixture.account(b.address).active = true;
    expect(await enroll(db, chain, b.address, secondInvite)).toEqual({ phase: "enrolling" });
    await advanceEnrollments(db, chain, block);
    await advanceEnrollments(db, chain, block);
    expect(await activationStatus(db, chain, b.address)).toMatchObject({ phase: "complete" });
    expect(fixture.account(b.address)).toMatchObject({ balance: 0n, limit: 2 });
    expect(fixture.submitted).toHaveLength(2);
  });
});
