import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
  decodeFunctionData, encodeAbiParameters, encodeFunctionResult, getAddress, numberToHex, toEventSelector,
  type Address, type Hex,
} from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { actionFunctions, playgroundCall, registryAbi, sponsorAbi } from "../src/lib/contracts";
import type { TransactionRecord } from "../src/lib/model";
import { runtime, type RawLog, type RawReceipt, type RawTransaction } from "../src/server/chain";
import type { Deployment } from "../src/server/config";
import type { Database } from "../src/server/db";
import { adminData, history, runSync, transactionRecord } from "../src/server/indexer";
import { claimSyncLease } from "../src/server/sync-lease";
import { openTestDatabase } from "./mongo-test";

const walletA = getAddress("0xa000000000000000000000000000000000000001");
const walletB = getAddress("0xb000000000000000000000000000000000000002");
const owner = getAddress("0xc000000000000000000000000000000000000003");
const sponsor = getAddress("0xd000000000000000000000000000000000000004");
const onboarding = getAddress("0xe000000000000000000000000000000000000005");
const registry = getAddress("0xf000000000000000000000000000000000000006");
const otherSponsor = getAddress("0xa000000000000000000000000000000000000007");
const otherTarget = getAddress("0xb000000000000000000000000000000000000008");
const playground = getAddress("0xe000000000000000000000000000000000000009");
const faucetSponsor = getAddress("0x0873e89858d3b08da1b7bd63a8846a12ffdb1356");
const faucetApproval = "0x7aeb3a6fc5527c1e9210b99d13a68b8456610b8d2d24aa64cf8ae060a911f372";
const network = "atlantic-indexer-test";
const topic = (name: string) => toEventSelector(name);
const hash = (value: bigint) => numberToHex(value, { size: 32 });
const indexed = (address: Address) => encodeAbiParameters([{ type: "address" }], [address]);

type Block = { number: Hex; hash: Hex; timestamp: Hex; transactions: Hex[] };
type RpcRequest = { id: number; method: string; params: unknown[] };
type Rule = readonly [gasLimit: bigint, feeCap: bigint, enabled: boolean];

class AtlanticFixture {
  finalized = 0n;
  archiveReadable = true;
  readonly blocks = new Map<bigint, Block>();
  readonly transactions = new Map<Hex, RawTransaction>();
  readonly receipts = new Map<Hex, RawReceipt>();
  readonly logs: RawLog[] = [];
  readonly vaults = new Map<bigint, bigint>();
  readonly faucetVaults = new Map<bigint, bigint>();
  readonly balances = new Map<string, bigint>();
  private readonly rules = new Map<string, Rule>();

  rule(at: bigint, target: Address, selector: Hex, value: Rule) {
    this.rules.set(`${at}:${target.toLowerCase()}:${selector}`, value);
  }

  block(number: bigint): Block {
    const existing = this.blocks.get(number);
    if (existing) return existing;
    const block = { number: numberToHex(number), hash: hash(500n + number),
      timestamp: numberToHex(1_800_000_000n + number), transactions: [] };
    this.blocks.set(number, block);
    return block;
  }

  transaction(at: bigint, options: {
    from?: Address; to?: Address; payer?: Address; gasUsed: bigint; success?: boolean;
    approved?: boolean; registered?: boolean; input?: Hex;
  }) {
    const block = this.block(at);
    const from = options.from ?? walletA;
    const to = options.to ?? onboarding;
    const payer = options.payer ?? sponsor;
    const index = block.transactions.length;
    const id = hash(1000n + at * 10n + BigInt(index));
    const input = options.input ?? actionFunctions.register.selector;
    const transaction: RawTransaction = {
      hash: id, type: "0x53", value: "0x0", nonce: "0x2", input, from, to, payer,
      blockHash: block.hash, blockNumber: block.number, transactionIndex: numberToHex(index),
    };
    const logs = [];
    if (options.approved) {
      logs.push(payer === faucetSponsor ? this.event(at, id, faucetSponsor, [faucetApproval, indexed(from), hash(2n)]) : this.event(at, id, sponsor, [
        topic("SponsorshipApproved(address,uint64,address,bytes4,uint256,address)"), indexed(from), hash(2n), indexed(to),
      ], encodeAbiParameters([{ type: "bytes4" }, { type: "uint256" }, { type: "address" }],
        [input.slice(0, 10) as Hex, 100n, from])));
    }
    if (options.registered) {
      logs.push(this.event(at, id, onboarding, [topic("Registered(address)"), indexed(from)]));
    }
    this.transactions.set(id, transaction);
    this.receipts.set(id, {
      transactionHash: id, type: "0x53", from, to, payer, logs, blockHash: block.hash, blockNumber: block.number,
      transactionIndex: numberToHex(index), status: options.success === false ? "0x0" : "0x1",
      gasUsed: numberToHex(options.gasUsed), effectiveGasPrice: "0x2",
    });
    block.transactions.push(id);
    return id;
  }

  event(at: bigint, transactionHash: Hex, address: Address, topics: [Hex, ...Hex[]], data: Hex = "0x"): RawLog {
    const block = this.block(at);
    const entry = { address, data, topics, transactionHash, blockNumber: block.number,
      blockHash: block.hash, logIndex: numberToHex(this.logs.length) };
    this.logs.push(entry);
    return entry;
  }

  rpc(method: string, params: unknown[]): unknown {
    switch (method) {
      case "eth_chainId": return "0xa8231";
      case "eth_getBlockByNumber":
        return this.blocks.get(params[0] === "finalized" ? this.finalized : BigInt(String(params[0]))) ?? null;
      case "eth_getTransactionByHash": return this.transactions.get(params[0] as Hex) ?? null;
      case "eth_getTransactionReceipt": return this.receipts.get(params[0] as Hex) ?? null;
      case "eth_getBalance": {
        const balance = this.balances.get(`${String(params[0]).toLowerCase()}:${BigInt(String(params[1]))}`);
        if (balance === undefined) throw new Error("No historical balance fixture");
        return numberToHex(balance);
      }
      case "eth_getLogs": {
        const filter = params[0] as { address: Address[]; fromBlock: Hex; toBlock: Hex };
        return this.logs.filter(({ address, blockNumber }) => filter.address.some(
          (target) => target.toLowerCase() === address.toLowerCase(),
        ) && BigInt(blockNumber) >= BigInt(filter.fromBlock) && BigInt(blockNumber) <= BigInt(filter.toBlock));
      }
      case "eth_call": return this.readContract(params);
      default: throw new Error(`Unexpected local RPC method ${method}`);
    }
  }

  private readContract([call, at]: unknown[]) {
    const { to, data } = call as { to: Address; data: Hex };
    if (to.toLowerCase() === registry.toLowerCase()) {
      const { functionName, args } = decodeFunctionData({ abi: registryAbi, data });
      if (functionName === "maxGasPriceOf") return hash(3n);
      if (functionName === "lockedBalanceOf") {
        if (!this.archiveReadable) throw new Error("Historical registry read unavailable");
        const vault = args?.[0] === faucetSponsor ? this.faucetVaults : this.vaults;
        const amount = vault.get(BigInt(String(at)));
        if (amount === undefined) throw new Error("No historical vault fixture");
        return hash(amount);
      }
    }
    if (to.toLowerCase() === sponsor.toLowerCase()) {
      const decoded = decodeFunctionData({ abi: sponsorAbi, data });
      switch (decoded.functionName) {
        case "owner": return encodeFunctionResult({ abi: sponsorAbi, functionName: "owner", result: owner });
        case "globalBudgetWei": return hash(10_000n);
        case "allocatedWei": return hash(2_000n);
        case "demoBudgetWei": return hash(2_000n);
        case "demoAllocatedWei": return hash(500n);
        case "paused": return hash(0n);
        case "rules": {
          const [target, selector] = decoded.args;
          const result = this.rules.get(`${BigInt(String(at))}:${target.toLowerCase()}:${selector}`) ?? [0n, 0n, false];
          return encodeFunctionResult({ abi: sponsorAbi, functionName: "rules", result });
        }
      }
    }
    throw new Error("Unexpected local contract read");
  }
}

async function reply(fixture: AtlanticFixture, request: IncomingMessage, response: ServerResponse) {
  let body = "";
  for await (const chunk of request) body += String(chunk);
  const { id, method, params } = JSON.parse(body) as RpcRequest;
  response.setHeader("Content-Type", "application/json");
  try {
    response.end(JSON.stringify({ jsonrpc: "2.0", id, result: fixture.rpc(method, params ?? []) }));
  } catch (error) {
    response.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: String(error) } }));
  }
}

describe("Atlantic ledger integration with local RPC fixtures", () => {
  let db: Database;
  let server: ReturnType<typeof createServer>;
  let fixture: AtlanticFixture;
  let chain: ReturnType<typeof runtime>;

  const sync = () => runSync(db, chain.config);

  async function queue(id: Hex, wallet: Address, nonce = "2") {
    const record: TransactionRecord = {
      hash: id, wallet, action: "register", status: "pending", payer: "unresolved",
      feeWei: null, blockNumber: null, timestamp: null,
    };
    const now = Date.now();
    await db.collection("operations").insertOne({
      network, hash: id, wallet, action: "register", raw: "0x", nonce, record,
      updated: now, status: "pending", last_attempt: now,
    });
  }

  beforeEach(async () => {
    fixture = new AtlanticFixture();
    fixture.block(0n);
    fixture.vaults.set(0n, 1_000n);
    server = createServer((request, response) => {
      void reply(fixture, request, response).catch(() => {
        response.statusCode = 500;
        response.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Local test RPC unavailable");
    const config: Deployment = {
      origin: undefined, dbUri: undefined, dbName: "pharos_welcome",
      network, sponsor, onboarding, registry, deployBlock: 1n,
      rpcUrl: `http://127.0.0.1:${address.port}`, issuer: null, operator: null, grant: 0n,
      vaultMinimum: null, vaultFeeCap: null, invites: [],
    };
    chain = runtime(config);
    db = await openTestDatabase();
  });

  afterEach(async () => {
    await db?.close();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    vi.restoreAllMocks();
  });

  it("keeps an included operation pending until finality, then persists its confirmed fee and registration", async () => {
    const id = fixture.transaction(1n, { approved: true, registered: true, gasUsed: 21n });
    fixture.vaults.set(1n, 958n);
    fixture.rule(1n, onboarding, actionFunctions.register.selector, [220_000n, 3n, true]);
    fixture.event(1n, id, sponsor, [
      topic("RuleSet(address,bytes4,uint64,uint64,bool)"), indexed(onboarding),
      encodeAbiParameters([{ type: "bytes4" }], [actionFunctions.register.selector]),
    ], encodeAbiParameters([{ type: "uint64" }, { type: "uint64" }, { type: "bool" }], [220_000n, 3n, true]));
    await queue(id, walletA);
    await sync();
    expect((await transactionRecord(db, chain, id))?.status).toBe("pending");

    const name = db.name;
    await db.close();
    db = await openTestDatabase(name);
    fixture.finalized = 1n;
    await sync();
    expect(await history(db, chain, walletA)).toMatchObject([
      { hash: id, status: "confirmed", payer: "sponsor", feeWei: "42", blockNumber: "1" },
    ]);
    expect(await history(db, chain, walletB)).toEqual([]);
    await expect(adminData(db, chain, owner)).resolves.toMatchObject({
      indexedBlock: "1", onboardedWallets: 1, verifiedSpendWei: "42", approvedCount: 1,
      confirmedSucceeded: 1, confirmedFailed: 0, spending: [{ spendWei: "42", count: 1 }],
      rules: [{ target: onboarding, selector: actionFunctions.register.selector, gasLimit: "220000", feeCapWei: "3", enabled: true }],
    });
    await expect(adminData(db, chain, walletB)).rejects.toMatchObject({ status: 403 });
  });

  it("shows finalized onboarding rules before their logs are indexed", async () => {
    fixture.finalized = 1n;
    fixture.block(1n);
    fixture.vaults.set(1n, 1_000n);
    fixture.rule(1n, onboarding, actionFunctions.register.selector, [220_000n, 3n, true]);
    fixture.rule(1n, onboarding, actionFunctions.claimBadge.selector, [160_000n, 5n, true]);

    const data = await adminData(db, chain, owner);
    expect(data.indexedBlock).toBeNull();
    expect(data.rules).toHaveLength(2);
    expect(data.rules).toEqual(expect.arrayContaining([
      { target: onboarding, selector: actionFunctions.register.selector, gasLimit: "220000", feeCapWei: "3", enabled: true },
      { target: onboarding, selector: actionFunctions.claimBadge.selector, gasLimit: "160000", feeCapWei: "5", enabled: true },
    ]));
  });

  it("shows indexed rules once and omits unconfigured onboarding rules", async () => {
    const customSelector = "0x12345678";
    fixture.rule(0n, onboarding, actionFunctions.register.selector, [220_000n, 3n, true]);
    await db.collection("rule_keys").insertMany([
      { network, target: onboarding, selector: actionFunctions.register.selector },
      { network, target: otherTarget, selector: customSelector },
    ]);

    const { rules } = await adminData(db, chain, owner);
    expect(rules).toHaveLength(2);
    expect(rules).toEqual(expect.arrayContaining([
      { target: onboarding, selector: actionFunctions.register.selector, gasLimit: "220000", feeCapWei: "3", enabled: true },
      { target: otherTarget, selector: customSelector, gasLimit: "0", feeCapWei: "0", enabled: false },
    ]));
  });

  it("serializes overlapping jobs across independent database clients", async () => {
    const second = await openTestDatabase(db.name);
    try {
      const [first, another] = await Promise.all([sync(), runSync(second, chain.config)]);
      expect([first, another].sort()).toEqual(["complete", "skipped"]);
    } finally {
      await second.close();
    }
  });

  it("resumes the pending queue beyond the first page on another database client", async () => {
    for (let index = 0; index < 12; index++) await queue(hash(BigInt(index)), walletA, String(index));
    const id = fixture.transaction(1n, { from: walletB, success: false, gasUsed: 21n });
    await queue(id, walletB);
    fixture.finalized = 1n;
    expect(await sync()).toBe("complete");
    expect(await transactionRecord(db, chain, id)).toMatchObject({ status: "pending" });

    const second = await openTestDatabase(db.name);
    try {
      expect(await runSync(second, chain.config)).toBe("complete");
      expect(await transactionRecord(second, chain, id)).toMatchObject({ status: "rejected", blockNumber: "1" });
    } finally {
      await second.close();
    }
  });

  it("resumes pending reconciliation after one operation consumes the sync deadline", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const stalled = hash(1n);
    const ready = fixture.transaction(1n, { from: walletB, success: false, gasUsed: 21n });
    await queue(stalled, walletA);
    await queue(ready, walletB);
    fixture.finalized = 1n;

    let deadline = new AbortController();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => ms === 15_000 ? deadline.signal : timeout(ms));
    const rpc = fixture.rpc.bind(fixture);
    vi.spyOn(fixture, "rpc").mockImplementation((method, params) => {
      if (method === "eth_getTransactionReceipt" && params[0] === stalled) deadline.abort();
      return rpc(method, params);
    });

    expect(await sync()).toBe("retry");
    expect(deadline.signal.aborted).toBe(true);
    expect(await transactionRecord(db, chain, ready)).toMatchObject({ status: "pending" });

    deadline = new AbortController();
    expect(await sync()).toBe("complete");
    expect(await transactionRecord(db, chain, ready)).toMatchObject({ status: "rejected", blockNumber: "1" });
  });

  it("takes over an expired job after reopening the database and resumes from its persisted cursor", async () => {
    fixture.finalized = 600n;
    fixture.block(600n);
    expect(await sync()).toBe("complete");
    expect(await db.collection("cursors").findOne({ network })).toMatchObject({ block: 256 });
    const abandoned = await claimSyncLease(db, network, new AbortController().signal, 0);
    expect(abandoned).toBeTruthy();
    const name = db.name;
    await db.close();
    db = await openTestDatabase(name);
    expect(await sync()).toBe("skipped");
    await db.collection<{ _id: string; expires: Date }>("sync_jobs")
      .updateOne({ _id: network }, { $set: { expires: new Date(0) } });
    expect(await sync()).toBe("complete");
    expect(await db.collection("cursors").findOne({ network })).toMatchObject({ block: 512 });
    expect(await sync()).toBe("complete");
    expect(await db.collection("cursors").findOne({ network })).toMatchObject({ block: 600 });
  });

  it("rejects writes from a worker after another client takes over its expired lease", async () => {
    const signal = new AbortController().signal;
    const stale = await claimSyncLease(db, network, signal, 0);
    if (!stale) throw new Error("Expected an initial lease");
    const jobs = db.collection<{ _id: string; expires: Date }>("sync_jobs");
    await jobs.updateOne({ _id: network }, { $set: { expires: new Date(0) } });
    const cursors = db.collection("cursors");
    const staleWrite = () => stale.write(db, (session) => cursors.insertOne({ network, block: 99 }, { session }));
    await expect(staleWrite()).rejects.toThrow();
    const second = await openTestDatabase(db.name);
    try {
      const active = await claimSyncLease(second, network, signal, 0);
      if (!active) throw new Error("Expected the expired lease to be acquired");
      await expect(staleWrite()).rejects.toThrow();
      await expect(stale.advance("unresolved_after", 99)).rejects.toThrow();
      await stale.release();
      expect(await claimSyncLease(db, network, signal, 0)).toBeNull();
      expect(await cursors.findOne({ network })).toBeNull();
      await active.write(second, (session) => second.collection("cursors").insertOne({ network, block: 1 }, { session }));
      expect(await cursors.findOne({ network })).toMatchObject({ block: 1 });
      await active.release();
    } finally {
      await second.close();
    }
  });

  it("reconciles two of our approvals together and excludes another sponsor’s unrelated fee", async () => {
    const success = fixture.transaction(1n, { approved: true, registered: true, gasUsed: 14n });
    const revert = fixture.transaction(1n, { from: walletB, approved: true, success: false, gasUsed: 19n });
    const unrelated = fixture.transaction(1n, { payer: otherSponsor, to: otherTarget, gasUsed: 31n });
    fixture.vaults.set(1n, 934n);
    fixture.finalized = 1n;
    await sync();

    expect(await transactionRecord(db, chain, success)).toMatchObject({ status: "confirmed", payer: "sponsor", feeWei: "28" });
    expect(await transactionRecord(db, chain, revert)).toMatchObject({ status: "failed", payer: "sponsor", feeWei: "38" });
    expect(await transactionRecord(db, chain, unrelated)).toBeNull();
    await expect(adminData(db, chain, owner)).resolves.toMatchObject({
      approvedCount: 2, confirmedFailed: 1, verifiedSpendWei: "66",
      spending: [{ spendWei: "66", count: 2 }], unresolvedCount: 0,
    });
  });

  it("confirms registration with another sponsor and leaves its fee outside this sponsor's totals", async () => {
    const external = fixture.transaction(1n, { payer: otherSponsor, registered: true, gasUsed: 21n });
    const internal = fixture.transaction(1n, { from: walletB, registered: true, gasUsed: 17n });
    fixture.vaults.set(1n, 1_000n);
    fixture.finalized = 1n;
    await sync();

    expect(await transactionRecord(db, chain, external)).toMatchObject({ status: "confirmed", payer: "unresolved", feeWei: null });
    expect(await transactionRecord(db, chain, internal)).toMatchObject({ status: "rejected", payer: "unresolved", feeWei: null });
    await expect(adminData(db, chain, owner)).resolves.toMatchObject({
      approvedCount: 0, confirmedSucceeded: 0, verifiedSpendWei: "0", wallets: [], spending: [],
    });
  });

  it("reconciles a finalized FaucetSponsor registration alongside another faucet use and excludes both from the custom budget", async () => {
    const receipt = fixture.transaction(1n, { payer: faucetSponsor, approved: true, registered: true, gasUsed: 21n });
    const unrelated = fixture.transaction(1n, { from: walletB, payer: faucetSponsor, to: otherTarget, approved: true, gasUsed: 31n });
    await queue(receipt, walletA);
    fixture.finalized = 1n;
    fixture.vaults.set(1n, 1_000n);
    fixture.faucetVaults.set(0n, 1_000n);
    fixture.faucetVaults.set(1n, 896n);
    fixture.archiveReadable = false;
    await sync();
    expect(await transactionRecord(db, chain, receipt)).toMatchObject({ status: "confirmed", payer: "unresolved", feeWei: null });

    fixture.archiveReadable = true;
    await sync();
    expect(await transactionRecord(db, chain, receipt)).toMatchObject({
      status: "confirmed", payer: "sponsor", sponsorshipPayer: faucetSponsor, feeWei: "42",
    });
    expect(await transactionRecord(db, chain, unrelated)).toBeNull();
    await expect(adminData(db, chain, owner)).resolves.toMatchObject({
      onboardedWallets: 1, approvedCount: 0, confirmedSucceeded: 0, verifiedSpendWei: "0", wallets: [], spending: [],
    });
  });

  it("reconciles the fee for an approved FaucetSponsor revert even without a registration event", async () => {
    const receipt = fixture.transaction(1n, { payer: faucetSponsor, approved: true, success: false, gasUsed: 21n });
    await queue(receipt, walletA);
    fixture.finalized = 1n;
    fixture.faucetVaults.set(0n, 1_000n);
    fixture.faucetVaults.set(1n, 958n);
    fixture.archiveReadable = false;
    await sync();
    expect(await transactionRecord(db, chain, receipt)).toMatchObject({ status: "failed", payer: "unresolved", feeWei: null });

    fixture.archiveReadable = true;
    await sync();
    expect(await transactionRecord(db, chain, receipt)).toMatchObject({
      status: "failed", payer: "sponsor", sponsorshipPayer: faucetSponsor, feeWei: "42",
    });
  });

  it("indexes a finalized test call only with its application event and attributes the FaucetSponsor charge", async () => {
    chain = runtime({ ...chain.config, playground });
    const options = { to: playground, input: playgroundCall.selector, payer: faucetSponsor, approved: true, gasUsed: 21n } as const;
    const id = fixture.transaction(1n, options);
    const event = fixture.event(1n, id, playground, [topic("TestRun(address,uint8)"), indexed(walletA)],
      encodeAbiParameters([{ type: "uint8" }], [1]));
    fixture.receipts.get(id)!.logs.push(event);
    const noEvent = fixture.transaction(2n, options);
    const wrongSender = fixture.event(2n, noEvent, playground, [topic("TestRun(address,uint8)"), indexed(walletB)],
      encodeAbiParameters([{ type: "uint8" }], [2]));
    fixture.receipts.get(noEvent)!.logs.push(wrongSender);
    fixture.finalized = 2n;
    fixture.faucetVaults.set(0n, 1_000n);
    fixture.faucetVaults.set(1n, 958n);
    fixture.faucetVaults.set(2n, 916n);

    await sync();
    expect(await transactionRecord(db, chain, id)).toMatchObject({ action: "runTest", status: "confirmed", payer: "sponsor", feeWei: "42" });
    expect(await transactionRecord(db, chain, noEvent)).toMatchObject({ action: "runTest", status: "failed", payer: "sponsor", feeWei: "42" });
  });

  it("counts an approved application failure while its fee is still unresolved", async () => {
    const id = fixture.transaction(1n, { approved: true, success: false, gasUsed: 19n });
    fixture.vaults.set(1n, 963n);
    fixture.finalized = 1n;
    await sync();

    expect(await transactionRecord(db, chain, id)).toMatchObject({ status: "failed", payer: "unresolved", feeWei: null });
    await expect(adminData(db, chain, owner)).resolves.toMatchObject({
      approvedCount: 1, confirmedSucceeded: 0, confirmedFailed: 1, unresolvedCount: 1, verifiedSpendWei: "0",
      wallets: [{ address: walletA, sponsored: 1, succeeded: 0, failed: 1, spendWei: "0" }],
    });
  });

  it.each(["vault debit mismatch", "unclassified registry activity"])("leaves an approved fee unresolved on %s", async (ambiguity) => {
    const id = fixture.transaction(1n, { approved: true, registered: true, gasUsed: 21n });
    fixture.vaults.set(1n, ambiguity === "vault debit mismatch" ? 957n : 958n);
    if (ambiguity === "unclassified registry activity") {
      fixture.event(1n, id, registry, [topic("UnknownRegistryChange()")]);
    }
    fixture.finalized = 1n;
    await sync();

    expect(await transactionRecord(db, chain, id)).toMatchObject({ status: "confirmed", payer: "unresolved", feeWei: null });
    await expect(adminData(db, chain, owner)).resolves.toMatchObject({
      approvedCount: 1, verifiedSpendWei: "0", unresolvedCount: 1, spending: [],
    });
  });

  it("requires the full historic sender debit for an included native rejection", async () => {
    const proven = fixture.transaction(1n, { success: false, gasUsed: 14n });
    const unknown = fixture.transaction(2n, { from: walletB, success: false, gasUsed: 22n });
    fixture.balances.set(`${walletA.toLowerCase()}:0`, 100n);
    fixture.balances.set(`${walletA.toLowerCase()}:1`, 72n);
    fixture.balances.set(`${walletB.toLowerCase()}:1`, 100n);
    fixture.balances.set(`${walletB.toLowerCase()}:2`, 55n);
    fixture.vaults.set(2n, 1_000n);
    fixture.finalized = 2n;
    await queue(proven, walletA);
    await queue(unknown, walletB);
    await sync();

    expect(await transactionRecord(db, chain, proven)).toMatchObject({ status: "rejected", payer: "sender", feeWei: "28" });
    expect(await transactionRecord(db, chain, unknown)).toMatchObject({ status: "rejected", payer: "unresolved", feeWei: null });
    await expect(adminData(db, chain, owner)).resolves.toMatchObject({
      approvedCount: 0, senderPaidFailed: 1, verifiedSpendWei: "0",
    });
  });

  it("leaves the cursor recoverable after a mismatched receipt hash", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const id = fixture.transaction(1n, { approved: true, registered: true, gasUsed: 21n });
    fixture.vaults.set(1n, 958n);
    fixture.finalized = 1n;
    const receipt = fixture.receipts.get(id)!;
    fixture.receipts.set(id, { ...receipt, transactionHash: hash(99n) });
    await sync();
    expect(await transactionRecord(db, chain, id)).toBeNull();
    await expect(adminData(db, chain, owner)).resolves.toMatchObject({ indexedBlock: null, onboardedWallets: 0 });
    expect(warning).toHaveBeenCalled();

    fixture.receipts.set(id, receipt);
    await sync();
    expect(await history(db, chain)).toMatchObject([{ hash: id, status: "confirmed", payer: "sponsor" }]);
  });

  it("reconciles another queued operation when one receipt cannot be validated", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const bad = fixture.transaction(1n, { approved: true, registered: true, gasUsed: 21n });
    const good = fixture.transaction(2n, { from: walletB, success: false, gasUsed: 21n });
    fixture.receipts.set(bad, { ...fixture.receipts.get(bad)!, transactionHash: hash(99n) });
    fixture.vaults.set(2n, 1_000n);
    fixture.finalized = 2n;
    await queue(bad, walletA);
    await queue(good, walletB);

    expect(await sync()).toBe("retry");
    expect(await transactionRecord(db, chain, bad)).toMatchObject({ status: "pending" });
    expect(await transactionRecord(db, chain, good)).toMatchObject({ status: "rejected" });
  });

  it("upgrades a finalized fee once a previously missing archive read becomes available", async () => {
    const id = fixture.transaction(1n, { approved: true, registered: true, gasUsed: 21n });
    fixture.vaults.set(1n, 958n);
    fixture.finalized = 1n;
    fixture.archiveReadable = false;
    await sync();
    expect(await transactionRecord(db, chain, id)).toMatchObject({ status: "confirmed", payer: "unresolved" });

    const name = db.name;
    await db.close();
    db = await openTestDatabase(name);
    fixture.archiveReadable = true;
    await sync();
    expect(await transactionRecord(db, chain, id)).toMatchObject({ status: "confirmed", payer: "sponsor", feeWei: "42" });
    await expect(adminData(db, chain, owner)).resolves.toMatchObject({ indexedBlock: "1", verifiedSpendWei: "42" });
  });

  it("rechecks fee attribution after inconsistent historical balance reads", async () => {
    const id = fixture.transaction(1n, { approved: true, registered: true, gasUsed: 21n });
    fixture.vaults.set(1n, 1_000n);
    fixture.finalized = 1n;
    await sync();
    expect(await transactionRecord(db, chain, id)).toMatchObject({ status: "confirmed", payer: "unresolved" });

    fixture.vaults.set(1n, 958n);
    await sync();
    expect(await transactionRecord(db, chain, id)).toMatchObject({ payer: "sponsor", feeWei: "42" });
  });

  it("retrieves an indexed receipt with either hexadecimal letter case", async () => {
    const id = fixture.transaction(1n, { approved: true, registered: true, gasUsed: 21n });
    fixture.vaults.set(1n, 958n);
    fixture.finalized = 1n;
    await sync();
    const displayed = `0x${id.slice(2).toUpperCase()}` as Hex;
    expect(await transactionRecord(db, chain, displayed)).toMatchObject({ hash: id, status: "confirmed" });
  });
});
