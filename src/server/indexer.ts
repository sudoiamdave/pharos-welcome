import type { DatabaseSync } from "node:sqlite";
import { decodeEventLog, getAddress, isAddress, isAddressEqual, zeroAddress, type Address, type Hex } from "viem";
import { actionFunctions, onboardingAbi, registryAbi, sponsorAbi } from "../lib/contracts";
import type { ActionId, AdminData, TransactionRecord } from "../lib/model";
import {
  checkChain, finalizedBlock, historicalBalance, lockedBalance, rawReceipt, rawTransaction, submission, tag,
  type RawLog, type RawReceipt, type RawTransaction, type Runtime,
} from "./chain";
import { inTransaction } from "./db";
import { advanceEnrollments } from "./enrollment";
import { ApiError } from "./http";
import { classifyReceipt, nativeApproval, reconcilesSponsor, type ReceiptObservation } from "./settlement";
import { parseVoucherData } from "../lib/voucher";
import { decodeSignedSponsoredTransaction } from "../lib/native";

type Pending = { hash: Hex; raw: Hex; record: string; updated: number; last_attempt: number };
type Indexed = { record: string; canonical_approval: number; settlement: string | null };

function same(left: string | null | undefined, right: string | null | undefined): boolean {
  return typeof left === "string" && typeof right === "string" && left.toLowerCase() === right.toLowerCase();
}

function logEvent(log: RawLog, name: "sponsor" | "onboarding") {
  try {
    return decodeEventLog({ abi: name === "sponsor" ? sponsorAbi : onboardingAbi, data: log.data, topics: log.topics });
  } catch {
    return null;
  }
}

function actionFor(chain: Runtime, tx: RawTransaction): ActionId | "other" {
  if (!same(tx.to, chain.config.onboarding)) return "other";
  if (tx.input === actionFunctions.register.selector) return "register";
  if (tx.input === actionFunctions.claimBadge.selector) return "claimBadge";
  return "other";
}

function eventMatches(chain: Runtime, tx: RawTransaction, receipt: RawReceipt, action: ActionId | "other"): boolean {
  if (action === "other") return true;
  const expected = action === "register" ? "Registered" : "WelcomeBadgeClaimed";
  return receipt.logs.some((log) => {
    if (!same(log.address, chain.config.onboarding)) return false;
    const event = logEvent(log, "onboarding");
    return event?.eventName === expected && same(event.args.wallet, tx.from);
  });
}

function approvalMatches(chain: Runtime, tx: RawTransaction, receipt: RawReceipt): boolean {
  return receipt.logs.some((log) => {
    if (!same(log.address, chain.config.sponsor)) return false;
    const event = logEvent(log, "sponsor");
    return event?.eventName === "SponsorshipApproved" && same(event.args.sender, tx.from) &&
      same(event.args.target, tx.to) && same(event.args.selector, tx.input.slice(0, 10)) &&
      event.args.nonce === BigInt(tx.nonce);
  });
}

async function senderPaid(chain: Runtime, tx: RawTransaction, item: ReceiptObservation, block: bigint, transactionCount: number) {
  if (block <= 0n || transactionCount !== 1 || item.success || BigInt(tx.value) !== 0n || item.fee <= 0n) return false;
  try {
    const [before, after] = await Promise.all([
      historicalBalance(chain, tx.from, block - 1n), historicalBalance(chain, tx.from, block),
    ]);
    return before - after === item.fee;
  } catch {
    return false;
  }
}

async function observe(chain: Runtime, tx: RawTransaction, receipt: RawReceipt, block: bigint, count: number, requestedAction?: ActionId | "other") {
  const action = requestedAction ?? actionFor(chain, tx);
  const externalSponsor = action !== "other" && typeof tx.payer === "string" && isAddress(tx.payer, { strict: false })
    && !same(tx.payer, zeroAddress) && !same(tx.payer, chain.config.sponsor) && (!receipt.payer || same(receipt.payer, tx.payer));
  const item: ReceiptObservation = {
    native: BigInt(receipt.type) === 0x53n && BigInt(tx.type) === 0x53n,
    requestedSponsor: same(tx.payer, chain.config.sponsor) && (!receipt.payer || same(receipt.payer, chain.config.sponsor)),
    externalSponsor,
    approvalMatches: approvalMatches(chain, tx, receipt),
    success: receipt.status === "0x1",
    applicationEvent: eventMatches(chain, tx, receipt, action),
    approvalRequired: !!requestedAction,
    fee: BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice),
    senderPaidProven: false,
  };
  if (item.native && item.requestedSponsor && !item.approvalMatches) {
    return { ...item, senderPaidProven: await senderPaid(chain, tx, item, block, count) };
  }
  return item;
}

function storeRecord(db: DatabaseSync, chain: Runtime, record: TransactionRecord, block: bigint, approval: boolean, settlement: string | null) {
  const network = chain.config.network;
  db.prepare(`INSERT INTO receipts VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (network, hash) DO UPDATE SET record=excluded.record,
      canonical_approval=excluded.canonical_approval, settlement=excluded.settlement`)
    .run(network, record.hash, record.wallet, JSON.stringify(record), Number(block), Number(approval), settlement);
  db.prepare("UPDATE operations SET status=?, updated=? WHERE network=? AND hash=?")
    .run(record.status, Date.now(), network, record.hash);
}

async function logs(chain: Runtime, addresses: Address[], from: bigint, to: bigint) {
  return chain.request<RawLog[]>("eth_getLogs", [{ address: addresses, fromBlock: tag(from), toBlock: tag(to) }]);
}

function writeLogMetadata(db: DatabaseSync, chain: Runtime, source: RawLog[]) {
  for (const log of source) {
    if (same(log.address, chain.config.onboarding)) {
      const onboarding = logEvent(log, "onboarding");
      if (onboarding?.eventName === "Registered") {
        db.prepare("INSERT OR IGNORE INTO registrations VALUES (?, ?)").run(chain.config.network, getAddress(onboarding.args.wallet));
      }
    }
    if (same(log.address, chain.config.sponsor)) {
      const sponsor = logEvent(log, "sponsor");
      if (sponsor?.eventName === "RuleSet") {
        db.prepare("INSERT OR IGNORE INTO rule_keys VALUES (?, ?, ?)")
          .run(chain.config.network, getAddress(sponsor.args.target), sponsor.args.selector);
      }
    }
  }
}

function relevant(log: RawLog, chain: Runtime): boolean {
  if (same(log.address, chain.config.sponsor)) return logEvent(log, "sponsor")?.eventName === "SponsorshipApproved";
  return same(log.address, chain.config.onboarding) && logEvent(log, "onboarding") !== null;
}

type Matched = { hash: Hex; tx: RawTransaction; receipt: RawReceipt; observation: ReceiptObservation; action: ActionId | "other" };

async function observedTransaction(db: DatabaseSync, chain: Runtime, hash: Hex, block: bigint, blockHash: Hex, count: number): Promise<Matched> {
  const [tx, receipt] = await Promise.all([rawTransaction(chain, hash), rawReceipt(chain, hash)]);
  if (!tx || !receipt || !same(tx.hash, hash) || !same(receipt.transactionHash, hash) ||
      !same(tx.from, receipt.from) || (tx.to !== null || receipt.to !== null) && !same(tx.to, receipt.to) ||
      !same(tx.blockHash, blockHash) || !same(receipt.blockHash, blockHash) || BigInt(receipt.blockNumber) !== block ||
      !same(tx.transactionIndex, receipt.transactionIndex)) throw new Error("Canonical receipt unavailable");
  const pending = db.prepare("SELECT action FROM operations WHERE network=? AND hash=?")
    .get(chain.config.network, hash)?.action as ActionId | "other" | undefined;
  const observation = await observe(chain, tx, receipt, block, count, pending);
  return { hash, tx, receipt, observation, action: pending ?? actionFor(chain, tx) };
}

async function verifySettlement(chain: Runtime, block: bigint, approved: ReceiptObservation[]) {
  if (block <= 0n || approved.length === 0) return { settled: false, evidence: null };
  try {
    const [prev, after, registryLogs] = await Promise.all([
      lockedBalance(chain, block - 1n), lockedBalance(chain, block), logs(chain, [chain.config.registry], block, block),
    ]);
    // Registry movement event definitions must be independently verified. A
    // block with an unclassified registry log cannot prove settlement here.
    const settled = reconcilesSponsor(prev, after, approved, registryLogs.length !== 0);
    return { settled, evidence: JSON.stringify({ before: String(prev), after: String(after), registryLogCount: registryLogs.length }) };
  } catch {
    return { settled: false, evidence: null };
  }
}

async function indexBlock(db: DatabaseSync, chain: Runtime, block: bigint, knownLogs?: RawLog[], extra: Hex[] = []) {
  const [header, source] = await Promise.all([
    chain.client.getBlock({ blockNumber: block }),
    knownLogs ?? logs(chain, [chain.config.sponsor, chain.config.onboarding], block, block),
  ]);
  const hashes = new Set<Hex>([...extra, ...source.filter((log) => relevant(log, chain)).map((log) => log.transactionHash)]);
  const observations: Matched[] = [];
  for (const hash of hashes) {
    if (!header.transactions.some((canonical) => same(canonical, hash))) throw new Error("Noncanonical transaction");
    observations.push(await observedTransaction(db, chain, hash, block, header.hash, header.transactions.length));
  }
  const approved = observations.filter(({ observation }) => nativeApproval(observation));
  const { settled, evidence } = await verifySettlement(chain, block, approved.map(({ observation }) => observation));
  inTransaction(db, () => {
    writeLogMetadata(db, chain, source);
    for (const { hash, tx, observation, action } of observations) {
      const outcome = classifyReceipt(observation, settled);
      const approval = nativeApproval(observation);
      const record: TransactionRecord = {
        ...outcome, hash, wallet: getAddress(tx.from), action,
        feeWei: outcome.payer === "unresolved" ? null : observation.fee.toString(),
        blockNumber: String(block), timestamp: Number(header.timestamp) * 1000,
      };
      if (outcome.payer === "unresolved") record.note = "The fee could not be reconciled with available Atlantic records.";
      if (outcome.status === "failed" && observation.success && !observation.applicationEvent) {
        record.note = "The expected onboarding event was absent from the receipt.";
      }
      storeRecord(db, chain, record, block, approval, approval ? evidence : null);
    }
  });
}

function getCursor(db: DatabaseSync, network: string): bigint | null {
  const cursor = db.prepare("SELECT block FROM cursors WHERE network=?").get(network);
  return cursor ? BigInt(Number(cursor.block)) : null;
}

async function backfill(db: DatabaseSync, chain: Runtime, finalized: bigint) {
  const network = chain.config.network;
  const start = (getCursor(db, network) ?? (chain.config.deployBlock - 1n)) + 1n;
  if (start > finalized) return;
  const end = start + 255n < finalized ? start + 255n : finalized;
  const source = await logs(chain, [chain.config.sponsor, chain.config.onboarding], start, end);
  const blocks = new Map<bigint, RawLog[]>();
  for (const log of source) {
    const number = BigInt(log.blockNumber);
    const current = blocks.get(number) ?? [];
    blocks.set(number, [...current, log]);
  }
  for (const [number, events] of blocks) await indexBlock(db, chain, number, events);
  db.prepare(`INSERT INTO cursors VALUES (?, ?) ON CONFLICT(network) DO UPDATE SET block=max(block, excluded.block)`)
    .run(network, Number(end));
}

async function refreshUnresolved(db: DatabaseSync, chain: Runtime) {
  // Reconcile late archive responses without rescanning previously finalized
  // history from the deployment block.
  const old = db.prepare(`SELECT DISTINCT block FROM receipts WHERE network=? AND canonical_approval=1
    AND settlement IS NULL ORDER BY block DESC LIMIT 2`).all(chain.config.network);
  for (const row of old) await indexBlock(db, chain, BigInt(Number(row.block)));
}

async function refreshPending(db: DatabaseSync, chain: Runtime, finalized: bigint) {
  const records = db.prepare(`SELECT hash, raw, record, updated, last_attempt FROM operations WHERE network=? AND status='pending'
    ORDER BY updated LIMIT 12`).all(chain.config.network) as Pending[];
  const blocks = new Map<bigint, Hex[]>();
  for (const row of records) {
    const receipt = await rawReceipt(chain, row.hash);
    if (receipt) {
      const block = BigInt(receipt.blockNumber);
      if (block <= finalized) blocks.set(block, [...(blocks.get(block) ?? []), row.hash]);
      continue;
    }
    const now = Date.now();
    if (row.last_attempt > now - 12_000) continue;
    if (await rawTransaction(chain, row.hash)) continue;
    const { fields } = await decodeSignedSponsoredTransaction(row.raw);
    const { expiry } = parseVoucherData(fields.payerData);
    if (expiry > BigInt(Math.floor(now / 1000))) {
      db.prepare("UPDATE operations SET last_attempt=? WHERE network=? AND hash=? AND status='pending'")
        .run(now, chain.config.network, row.hash);
      await submission(chain, row.raw, row.hash);
    } else if (now - row.updated > 600_000) {
      const record = JSON.parse(row.record) as TransactionRecord;
      const expired = { ...record, status: "rejected", note: "The quote expired before a finalized receipt appeared." };
      db.prepare("UPDATE operations SET updated=?, status='rejected', record=? WHERE network=? AND hash=? AND status='pending'")
        .run(now, JSON.stringify(expired), chain.config.network, row.hash);
    }
  }
  for (const [block, hashes] of blocks) await indexBlock(db, chain, block, undefined, hashes);
}

const state = globalThis as typeof globalThis & { welcomeWorkers?: Map<string, { ran: number; busy: boolean; timer: NodeJS.Timeout }> };

export function scheduleSync(db: DatabaseSync, chain: Runtime): void {
  state.welcomeWorkers ??= new Map();
  const key = `${chain.config.dbPath}:${chain.config.network}`;
  let worker = state.welcomeWorkers.get(key);
  if (!worker) {
    const timer = setInterval(() => scheduleSync(db, chain), 12_000);
    timer.unref();
    worker = { ran: 0, busy: false, timer };
    state.welcomeWorkers.set(key, worker);
  }
  if (worker.busy || Date.now() - worker.ran < 4_000) return;
  worker.busy = true;
  const running = worker;
  void (async () => {
    try {
      await checkChain(chain);
      const head = await finalizedBlock(chain);
      if (head.number === null) return;
      const consume = async () => {
        await refreshPending(db, chain, head.number);
        await backfill(db, chain, head.number);
        await refreshUnresolved(db, chain);
      };
      const outcomes = await Promise.allSettled([advanceEnrollments(db, chain, head.number), consume()]);
      if (outcomes.some(({ status }) => status === "rejected")) console.warn("An Atlantic sync task will retry on the next request.");
    } catch {
      console.warn("Could not read the finalized Atlantic head.");
    } finally {
      running.ran = Date.now();
      running.busy = false;
    }
  })();
}

function readRecords(db: DatabaseSync, chain: Runtime, wallet?: Address): TransactionRecord[] {
  const network = chain.config.network;
  const scope = wallet ? " AND wallet=?" : "";
  const parameters = wallet ? [network, wallet] : [network];
  const indexed = db.prepare(`SELECT record FROM receipts WHERE network=?${scope} ORDER BY block DESC LIMIT 50`).all(...parameters);
  const pending = db.prepare(`SELECT record FROM operations o WHERE network=?${scope}
    AND NOT EXISTS (SELECT 1 FROM receipts r WHERE r.network=o.network AND r.hash=o.hash)
    ORDER BY updated DESC LIMIT 50`).all(...parameters);
  return [...pending, ...indexed].map(({ record }) => JSON.parse(String(record)) as TransactionRecord).slice(0, 50);
}

export const history = readRecords;

export function transactionRecord(db: DatabaseSync, chain: Runtime, hash: Hex): TransactionRecord | null {
  const params = [chain.config.network, hash];
  const row = db.prepare("SELECT record FROM receipts WHERE network=? AND hash=?").get(...params) ??
    db.prepare("SELECT record FROM operations WHERE network=? AND hash=?").get(...params);
  return row ? JSON.parse(String(row.record)) as TransactionRecord : null;
}

export async function adminData(db: DatabaseSync, chain: Runtime, wallet: Address): Promise<AdminData> {
  await checkChain(chain);
  const { sponsor, network, registry } = chain.config;
  const finalized = (await finalizedBlock(chain)).number;
  const read = (functionName: "owner" | "globalBudgetWei" | "allocatedWei" | "demoBudgetWei" | "demoAllocatedWei" | "paused") =>
    chain.client.readContract({ address: sponsor, abi: sponsorAbi, functionName, blockNumber: finalized });
  const owner = await read("owner") as Address;
  if (!isAddressEqual(wallet, owner)) throw new ApiError(403, "owner_required", "Connect the sponsor owner wallet.");
  scheduleSync(db, chain);
  const [lockedWei, feeCapWei, globalBudgetWei, allocatedWei, demoBudgetWei, demoAllocatedWei, paused] = await Promise.all([
    lockedBalance(chain, finalized),
    chain.client.readContract({ address: registry, abi: registryAbi, functionName: "maxGasPriceOf", args: [sponsor], blockNumber: finalized }),
    read("globalBudgetWei"), read("allocatedWei"), read("demoBudgetWei"), read("demoAllocatedWei"), read("paused"),
  ]);
  const keys = db.prepare("SELECT target, selector FROM rule_keys WHERE network=? ORDER BY target,selector LIMIT 100").all(network)
    .map((row) => ({ target: row.target as Address, selector: row.selector as Hex }));
  const rules = await Promise.all(keys.map(async ({ target, selector }) => {
    const [gasLimit, feeLimit, enabled] = await chain.client.readContract({
      address: sponsor, abi: sponsorAbi, functionName: "rules", args: [target, selector], blockNumber: finalized,
    });
    return { target, selector, enabled, gasLimit: String(gasLimit), feeCapWei: String(feeLimit) };
  }));
  const indexed = db.prepare("SELECT record, canonical_approval, settlement FROM receipts WHERE network=?").all(network) as Indexed[];
  let approvedCount = 0, confirmedSucceeded = 0, confirmedFailed = 0, senderPaidFailed = 0, unresolvedCount = 0;
  let verifiedSpend = 0n;
  const byWallet = new Map<Address, AdminData["wallets"][number]>();
  const byDate = new Map<string, AdminData["spending"][number]>();
  for (const item of indexed) {
    const record = JSON.parse(item.record) as TransactionRecord;
    if (record.payer === "unresolved") unresolvedCount++;
    if (record.status !== "confirmed" && record.payer === "sender") senderPaidFailed++;
    if (!item.canonical_approval) continue;
    approvedCount++;
    if (record.status === "confirmed") confirmedSucceeded++;
    else confirmedFailed++;
    const walletTotal = byWallet.get(record.wallet) ?? { address: record.wallet, sponsored: 0, succeeded: 0, failed: 0, spendWei: "0" };
    const fee = record.payer === "sponsor" && record.feeWei !== null ? BigInt(record.feeWei) : 0n;
    byWallet.set(record.wallet, {
      ...walletTotal, sponsored: walletTotal.sponsored + 1,
      succeeded: walletTotal.succeeded + Number(record.status === "confirmed"),
      failed: walletTotal.failed + Number(record.status !== "confirmed"), spendWei: String(BigInt(walletTotal.spendWei) + fee),
    });
    if (record.payer !== "sponsor" || record.timestamp === null) continue;
    const date = new Date(record.timestamp).toISOString().slice(0, 10);
    const day = byDate.get(date) ?? { date, spendWei: "0", count: 0 };
    byDate.set(date, { date, spendWei: String(BigInt(day.spendWei) + fee), count: day.count + 1 });
    verifiedSpend += fee;
  }
  const onboarded = db.prepare("SELECT count(*) AS total FROM registrations WHERE network=?").get(network);
  const cursor = getCursor(db, network);
  return {
    sponsor, owner, finalizedBlock: String(finalized), indexedBlock: cursor === null ? null : String(cursor),
    lockedWei: String(lockedWei), feeCapWei: String(feeCapWei), globalBudgetWei: String(globalBudgetWei),
    allocatedWei: String(allocatedWei), demoBudgetWei: String(demoBudgetWei), demoAllocatedWei: String(demoAllocatedWei), paused: Boolean(paused),
    approvedCount, confirmedSucceeded, confirmedFailed, senderPaidFailed, onboardedWallets: Number(onboarded?.total ?? 0),
    verifiedSpendWei: String(verifiedSpend), unresolvedCount, wallets: [...byWallet.values()], history: readRecords(db, chain),
    spending: [...byDate.values()].sort((one, two) => one.date.localeCompare(two.date)), rules,
  };
}
