import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  decodeFunctionData, encodeAbiParameters, encodeFunctionResult, getAddress, numberToHex, toEventSelector,
  type Address, type Hex,
} from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { actionFunctions, registryAbi, sponsorAbi } from "../src/lib/contracts";
import type { TransactionRecord } from "../src/lib/model";
import { runtime, type RawLog, type RawReceipt, type RawTransaction } from "../src/server/chain";
import type { Deployment } from "../src/server/config";
import { openDatabase } from "../src/server/db";
import { adminData, history, scheduleSync, transactionRecord } from "../src/server/indexer";

const walletA = getAddress("0xa000000000000000000000000000000000000001");
const walletB = getAddress("0xb000000000000000000000000000000000000002");
const owner = getAddress("0xc000000000000000000000000000000000000003");
const sponsor = getAddress("0xd000000000000000000000000000000000000004");
const onboarding = getAddress("0xe000000000000000000000000000000000000005");
const registry = getAddress("0xf000000000000000000000000000000000000006");
const otherSponsor = getAddress("0xa000000000000000000000000000000000000007");
const otherTarget = getAddress("0xb000000000000000000000000000000000000008");
const network = "atlantic-indexer-test";
const topic = (name: string) => toEventSelector(name);
const hash = (value: bigint) => numberToHex(value, { size: 32 });
const indexed = (address: Address) => encodeAbiParameters([{ type: "address" }], [address]);

type Block = { number: Hex; hash: Hex; timestamp: Hex; transactions: Hex[] };
type RpcRequest = { id: number; method: string; params: unknown[] };

class AtlanticFixture {
  finalized = 0n;
  archiveReadable = true;
  readonly blocks = new Map<bigint, Block>();
  readonly transactions = new Map<Hex, RawTransaction>();
  readonly receipts = new Map<Hex, RawReceipt>();
  readonly logs: RawLog[] = [];
  readonly vaults = new Map<bigint, bigint>();
  readonly balances = new Map<string, bigint>();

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
      logs.push(this.event(at, id, sponsor, [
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
      const { functionName } = decodeFunctionData({ abi: registryAbi, data });
      if (functionName === "maxGasPriceOf") return hash(3n);
      if (functionName === "lockedBalanceOf") {
        if (!this.archiveReadable) throw new Error("Historical registry read unavailable");
        const amount = this.vaults.get(BigInt(String(at)));
        if (amount === undefined) throw new Error("No historical vault fixture");
        return hash(amount);
      }
    }
    if (to.toLowerCase() === sponsor.toLowerCase()) {
      const { functionName } = decodeFunctionData({ abi: sponsorAbi, data });
      switch (functionName) {
        case "owner": return encodeFunctionResult({ abi: sponsorAbi, functionName, result: owner });
        case "globalBudgetWei": return hash(10_000n);
        case "allocatedWei": return hash(2_000n);
        case "demoBudgetWei": return hash(2_000n);
        case "demoAllocatedWei": return hash(500n);
        case "paused": return hash(0n);
        case "rules": return encodeFunctionResult({ abi: sponsorAbi, functionName, result: [220_000n, 3n, true] });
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

type Worker = { ran: number; busy: boolean; timer: NodeJS.Timeout };
const workerState = globalThis as typeof globalThis & { welcomeWorkers?: Map<string, Worker> };

describe("Atlantic ledger integration with local RPC fixtures", () => {
  let directory: string;
  let db: DatabaseSync;
  let server: ReturnType<typeof createServer>;
  let fixture: AtlanticFixture;
  let chain: ReturnType<typeof runtime>;

  const workerKey = () => `${chain.config.dbPath}:${chain.config.network}`;
  const worker = () => workerState.welcomeWorkers?.get(workerKey());

  async function sync() {
    // Run the next scheduled turn without waiting through its production throttle.
    const previous = worker();
    if (previous) previous.ran = 0;
    scheduleSync(db, chain);
    await vi.waitFor(() => expect(worker()?.busy).toBe(false));
  }

  function queue(id: Hex, wallet: Address) {
    const record: TransactionRecord = {
      hash: id, wallet, action: "register", status: "pending", payer: "unresolved",
      feeWei: null, blockNumber: null, timestamp: null,
    };
    db.prepare("INSERT INTO operations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(network, id, wallet, "register", "0x", "2", JSON.stringify(record), Date.now(), "pending", Date.now());
  }

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "pharos-indexer-"));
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
      origin: undefined, dbPath: join(directory, "index.sqlite"), network, sponsor, onboarding, registry, deployBlock: 1n,
      rpcUrl: `http://127.0.0.1:${address.port}`, issuer: null, operator: null, grant: 0n,
      vaultMinimum: null, vaultFeeCap: null, invites: [],
    };
    chain = runtime(config);
    db = openDatabase(config.dbPath);
  });

  afterEach(async () => {
    const entry = worker();
    if (entry) {
      await vi.waitFor(() => expect(entry.busy).toBe(false));
      clearInterval(entry.timer);
      workerState.welcomeWorkers?.delete(workerKey());
    }
    db.close();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(directory, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("keeps an included operation pending until finality, then persists its confirmed fee and registration", async () => {
    const id = fixture.transaction(1n, { approved: true, registered: true, gasUsed: 21n });
    fixture.vaults.set(1n, 958n);
    fixture.event(1n, id, sponsor, [
      topic("RuleSet(address,bytes4,uint64,uint64,bool)"), indexed(onboarding),
      encodeAbiParameters([{ type: "bytes4" }], [actionFunctions.register.selector]),
    ], encodeAbiParameters([{ type: "uint64" }, { type: "uint64" }, { type: "bool" }], [220_000n, 3n, true]));
    queue(id, walletA);
    await sync();
    expect(transactionRecord(db, chain, id)?.status).toBe("pending");

    fixture.finalized = 1n;
    await sync();
    db.close();
    db = openDatabase(chain.config.dbPath);
    expect(history(db, chain, walletA)).toMatchObject([
      { hash: id, status: "confirmed", payer: "sponsor", feeWei: "42", blockNumber: "1" },
    ]);
    expect(history(db, chain, walletB)).toEqual([]);
    await expect(adminData(db, chain, owner)).resolves.toMatchObject({
      indexedBlock: "1", onboardedWallets: 1, verifiedSpendWei: "42", approvedCount: 1,
      confirmedSucceeded: 1, confirmedFailed: 0, spending: [{ spendWei: "42", count: 1 }],
      rules: [{ target: onboarding, selector: actionFunctions.register.selector, gasLimit: "220000", feeCapWei: "3", enabled: true }],
    });
    await expect(adminData(db, chain, walletB)).rejects.toMatchObject({ status: 403 });
  });

  it("reconciles two of our approvals together and excludes another sponsor’s unrelated fee", async () => {
    const success = fixture.transaction(1n, { approved: true, registered: true, gasUsed: 14n });
    const revert = fixture.transaction(1n, { from: walletB, approved: true, success: false, gasUsed: 19n });
    const unrelated = fixture.transaction(1n, { payer: otherSponsor, to: otherTarget, gasUsed: 31n });
    fixture.vaults.set(1n, 934n);
    fixture.finalized = 1n;
    await sync();

    expect(transactionRecord(db, chain, success)).toMatchObject({ status: "confirmed", payer: "sponsor", feeWei: "28" });
    expect(transactionRecord(db, chain, revert)).toMatchObject({ status: "failed", payer: "sponsor", feeWei: "38" });
    expect(transactionRecord(db, chain, unrelated)).toBeNull();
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

    expect(transactionRecord(db, chain, external)).toMatchObject({ status: "confirmed", payer: "unresolved", feeWei: null });
    expect(transactionRecord(db, chain, internal)).toMatchObject({ status: "rejected", payer: "unresolved", feeWei: null });
    await expect(adminData(db, chain, owner)).resolves.toMatchObject({
      approvedCount: 0, confirmedSucceeded: 0, verifiedSpendWei: "0", wallets: [], spending: [],
    });
  });

  it("counts an approved application failure while its fee is still unresolved", async () => {
    const id = fixture.transaction(1n, { approved: true, success: false, gasUsed: 19n });
    fixture.vaults.set(1n, 963n);
    fixture.finalized = 1n;
    await sync();

    expect(transactionRecord(db, chain, id)).toMatchObject({ status: "failed", payer: "unresolved", feeWei: null });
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

    expect(transactionRecord(db, chain, id)).toMatchObject({ status: "confirmed", payer: "unresolved", feeWei: null });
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
    queue(proven, walletA);
    queue(unknown, walletB);
    await sync();

    expect(transactionRecord(db, chain, proven)).toMatchObject({ status: "rejected", payer: "sender", feeWei: "28" });
    expect(transactionRecord(db, chain, unknown)).toMatchObject({ status: "rejected", payer: "unresolved", feeWei: null });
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
    expect(transactionRecord(db, chain, id)).toBeNull();
    await expect(adminData(db, chain, owner)).resolves.toMatchObject({ indexedBlock: null, onboardedWallets: 0 });
    expect(warning).toHaveBeenCalled();

    fixture.receipts.set(id, receipt);
    await sync();
    expect(history(db, chain)).toMatchObject([{ hash: id, status: "confirmed", payer: "sponsor" }]);
  });

  it("upgrades a finalized fee once a previously missing archive read becomes available", async () => {
    const id = fixture.transaction(1n, { approved: true, registered: true, gasUsed: 21n });
    fixture.vaults.set(1n, 958n);
    fixture.finalized = 1n;
    fixture.archiveReadable = false;
    await sync();
    expect(transactionRecord(db, chain, id)).toMatchObject({ status: "confirmed", payer: "unresolved" });

    fixture.archiveReadable = true;
    await sync();
    expect(transactionRecord(db, chain, id)).toMatchObject({ status: "confirmed", payer: "sponsor", feeWei: "42" });
    await expect(adminData(db, chain, owner)).resolves.toMatchObject({ indexedBlock: "1", verifiedSpendWei: "42" });
  });
});
