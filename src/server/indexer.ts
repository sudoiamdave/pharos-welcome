import type { ClientSession, ObjectId, WithId } from "mongodb";
import { decodeEventLog, getAddress, isAddress, isAddressEqual, zeroAddress, type Address, type Hex } from "viem";
import { actionFunctions, onboardingAbi, playgroundAbi, playgroundCall, registryAbi, sponsorAbi } from "../lib/contracts";
import type { ActionId, AdminData, TransactionRecord } from "../lib/model";
import {
  checkChain, finalizedBlock, historicalBalance, lockedBalance, rawReceipt, rawTransaction, runtime, submission, tag,
  type RawLog, type RawReceipt, type RawTransaction, type Runtime,
} from "./chain";
import type { Deployment } from "./config";
import type { Database } from "./db";
import { advanceEnrollments } from "./enrollment";
import { faucetApprovalLog, faucetApprovalMatches } from "./faucet-sponsor";
import { ApiError } from "./http";
import { expiredQuoteMessage, refusedQuoteMessage, rejectedWithoutReceipt, type Operation } from "./operations";
import { classifyReceipt, nativeApproval, reconcilesSponsor, type ReceiptObservation } from "./settlement";
import { parseVoucherData } from "../lib/voucher";
import { decodeSignedSponsoredTransaction } from "../lib/native";
import { FAUCET_SPONSOR } from "../lib/network";
import { claimSyncLease, type SyncLease } from "./sync-lease";

type SettlementEvidence = { before: string; after: string; registryLogCount: number };
type Receipt = {
  network: string; hash: Hex; wallet: Address; record: TransactionRecord; block: number;
  canonical_approval: boolean; settlement: SettlementEvidence | null;
};
type Registration = { network: string; wallet: Address };
type RuleKey = { network: string; target: Address; selector: Hex };

function storageNumber(value: bigint): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new Error("Atlantic block number or timestamp is out of range");
  return number;
}

function same(left: string | null | undefined, right: string | null | undefined): boolean {
  return typeof left === "string" && typeof right === "string" && left.toLowerCase() === right.toLowerCase();
}

const eventAbis = { sponsor: sponsorAbi, onboarding: onboardingAbi, playground: playgroundAbi } as const;

function logEvent(log: RawLog, name: keyof typeof eventAbis) {
  try {
    return decodeEventLog({ abi: eventAbis[name], data: log.data, topics: log.topics });
  } catch {
    return null;
  }
}

function actionFor(chain: Runtime, tx: RawTransaction): ActionId | "other" {
  if (same(tx.to, chain.config.playground) && tx.input === playgroundCall.selector) return "runTest";
  if (!same(tx.to, chain.config.onboarding)) return "other";
  if (tx.input === actionFunctions.register.selector) return "register";
  if (tx.input === actionFunctions.claimBadge.selector) return "claimBadge";
  return "other";
}

function eventMatches(chain: Runtime, tx: RawTransaction, receipt: RawReceipt, action: ActionId | "other"): boolean {
  if (action === "other") return true;
  const contract = action === "runTest" ? "playground" : "onboarding";
  const expected = action === "runTest" ? "TestRun" : action === "register" ? "Registered" : "WelcomeBadgeClaimed";
  return receipt.logs.some((log) => {
    if (!same(log.address, chain.config[contract])) return false;
    const event = logEvent(log, contract);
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

async function observe(
  chain: Runtime, tx: RawTransaction, receipt: RawReceipt, block: bigint, count: number,
  requestedAction?: ActionId | "other", faucet = false,
) {
  const action = requestedAction ?? actionFor(chain, tx);
  const externalSponsor = action !== "other" && typeof tx.payer === "string" && isAddress(tx.payer, { strict: false })
    && !same(tx.payer, zeroAddress) && !same(tx.payer, chain.config.sponsor) && (!receipt.payer || same(receipt.payer, tx.payer));
  const item: ReceiptObservation = {
    native: BigInt(receipt.type) === 0x53n && BigInt(tx.type) === 0x53n,
    requestedSponsor: faucet || same(tx.payer, chain.config.sponsor) && (!receipt.payer || same(receipt.payer, chain.config.sponsor)),
    externalSponsor,
    approvalMatches: faucet ? faucetApprovalMatches(tx, receipt) : approvalMatches(chain, tx, receipt),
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

async function writeReceipts(db: Database, session: ClientSession, network: string, items: Receipt[]) {
  if (!items.length) return;
  const receipts = db.collection<Receipt>("receipts");
  const existing = await receipts.find({ network, hash: { $in: items.map(({ hash }) => hash) } }, { session }).toArray();
  const previous = new Map(existing.map((item) => [item.hash, item]));
  const accepted = items.map((item) => {
    const current = previous.get(item.hash);
    if (current && ((current.settlement && !item.settlement) ||
      (current.record.payer !== "unresolved" && item.record.payer === "unresolved"))) return current;
    return item;
  });
  const changes = accepted.filter((item) => item !== previous.get(item.hash));
  if (changes.length) await receipts.bulkWrite(changes.map(({ hash, wallet, block, record, canonical_approval, settlement }) => ({
    updateOne: {
      filter: { network, hash },
      update: { $setOnInsert: { network, hash, wallet, block }, $set: { record, canonical_approval, settlement } },
      upsert: true,
    },
  })), { session });
  const updated = Date.now();
  await db.collection<Operation>("operations").bulkWrite(accepted.map(({ hash, record }) => ({
    updateOne: { filter: { network, hash }, update: {
      $set: { status: record.status, updated, record }, $unset: { refusedBeforeInclusion: "", retryableBeforeReceipt: "" },
    } },
  })), { session });
}

async function logs(chain: Runtime, addresses: Address[], from: bigint, to: bigint) {
  return chain.request<RawLog[]>("eth_getLogs", [{ address: addresses, fromBlock: tag(from), toBlock: tag(to) }]);
}

function applicationAddresses(chain: Runtime) {
  const { sponsor, onboarding, playground } = chain.config;
  return playground ? [sponsor, onboarding, playground] : [sponsor, onboarding];
}

function blockMetadata(chain: Runtime, source: RawLog[]) {
  const network = chain.config.network;
  const registrations: Registration[] = [];
  const ruleKeys: RuleKey[] = [];
  for (const log of source) {
    if (same(log.address, chain.config.onboarding)) {
      const onboarding = logEvent(log, "onboarding");
      if (onboarding?.eventName === "Registered") {
        registrations.push({ network, wallet: getAddress(onboarding.args.wallet) });
      }
    }
    if (same(log.address, chain.config.sponsor)) {
      const sponsor = logEvent(log, "sponsor");
      if (sponsor?.eventName === "RuleSet") {
        ruleKeys.push({ network, target: getAddress(sponsor.args.target), selector: sponsor.args.selector });
      }
    }
  }
  return { registrations, ruleKeys };
}

function relevant(log: RawLog, chain: Runtime): boolean {
  if (same(log.address, chain.config.sponsor)) return logEvent(log, "sponsor")?.eventName === "SponsorshipApproved";
  if (same(log.address, chain.config.playground)) return logEvent(log, "playground")?.eventName === "TestRun";
  return same(log.address, chain.config.onboarding) && logEvent(log, "onboarding") !== null;
}

type Matched = {
  hash: Hex; tx: RawTransaction; receipt: RawReceipt; observation: ReceiptObservation;
  action: ActionId | "other"; faucet: boolean;
};

async function canonicalTransaction(chain: Runtime, hash: Hex, block: bigint, blockHash: Hex) {
  const [tx, receipt] = await Promise.all([rawTransaction(chain, hash), rawReceipt(chain, hash)]);
  if (!tx || !receipt || !same(tx.hash, hash) || !same(receipt.transactionHash, hash) ||
      !same(tx.from, receipt.from) || (tx.to !== null || receipt.to !== null) && !same(tx.to, receipt.to) ||
      !same(tx.blockHash, blockHash) || !same(receipt.blockHash, blockHash) || BigInt(receipt.blockNumber) !== block ||
      !same(tx.transactionIndex, receipt.transactionIndex)) throw new Error("Canonical receipt unavailable");
  return { tx, receipt };
}

async function observedTransaction(db: Database, chain: Runtime, hash: Hex, block: bigint, blockHash: Hex, count: number): Promise<Matched> {
  const { tx, receipt } = await canonicalTransaction(chain, hash, block, blockHash);
  const pending = (await db.collection<Operation>("operations").findOne(
    { network: chain.config.network, hash }, { projection: { action: 1, _id: 0 } },
  ))?.action;
  const exactAction = actionFor(chain, tx);
  const action = pending ?? exactAction;
  const faucet = action === exactAction && (action === "register" || action === "runTest") && BigInt(tx.value) === 0n
    && same(tx.payer, FAUCET_SPONSOR) && (!receipt.payer || same(receipt.payer, FAUCET_SPONSOR));
  const observation = await observe(chain, tx, receipt, block, count, pending, faucet);
  return { hash, tx, receipt, observation, action, faucet };
}

async function verifySettlement(chain: Runtime, block: bigint, approved: ReceiptObservation[], payer = chain.config.sponsor) {
  if (block <= 0n || approved.length === 0) return { settled: false, evidence: null };
  try {
    const [prev, after, registryLogs] = await Promise.all([
      lockedBalance(chain, block - 1n, payer), lockedBalance(chain, block, payer), logs(chain, [chain.config.registry], block, block),
    ]);
    // Registry movement event definitions must be independently verified. A
    // block with an unclassified registry log cannot prove settlement here.
    const settled = reconcilesSponsor(prev, after, approved, registryLogs.length !== 0);
    return { settled, evidence: { before: String(prev), after: String(after), registryLogCount: registryLogs.length } };
  } catch {
    return { settled: false, evidence: null };
  }
}

async function verifyFaucetSettlement(
  chain: Runtime, block: bigint, blockHash: Hex, canonical: Set<string>, approvals: Matched[],
) {
  const unavailable = { settled: false, evidence: null };
  if (!approvals.length) return unavailable;
  try {
    const activity = (await logs(chain, [FAUCET_SPONSOR], block, block)).filter(faucetApprovalLog);
    if (activity.some((log) => !same(log.blockHash, blockHash) || BigInt(log.blockNumber) !== block ||
        !canonical.has(log.transactionHash.toLowerCase()))) return unavailable;
    const hashes = new Set(activity.map((log) => log.transactionHash.toLowerCase() as Hex));
    const observations = approvals.map(({ observation }) => observation);
    for (const { hash } of approvals) {
      if (!hashes.delete(hash.toLowerCase() as Hex)) return unavailable;
    }
    for (const hash of hashes) {
      const { tx, receipt } = await canonicalTransaction(chain, hash, block, blockHash);
      if (BigInt(tx.type) !== 0x53n || BigInt(receipt.type) !== 0x53n || !same(tx.payer, FAUCET_SPONSOR)) continue;
      if ((receipt.payer && !same(receipt.payer, FAUCET_SPONSOR)) || !faucetApprovalMatches(tx, receipt)) return unavailable;
      observations.push({
        native: true, requestedSponsor: true, approvalMatches: true, externalSponsor: false, approvalRequired: true,
        success: receipt.status === "0x1", applicationEvent: false, senderPaidProven: false,
        fee: BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice),
      });
    }
    return verifySettlement(chain, block, observations, FAUCET_SPONSOR);
  } catch {
    return unavailable;
  }
}

async function indexBlock(db: Database, chain: Runtime, lease: SyncLease, block: bigint, knownLogs?: RawLog[], extra: Hex[] = []) {
  lease.signal.throwIfAborted();
  const [header, source] = await Promise.all([
    chain.client.getBlock({ blockNumber: block }),
    knownLogs ?? logs(chain, applicationAddresses(chain), block, block),
  ]);
  if (source.some((log) => !same(log.blockHash, header.hash) || BigInt(log.blockNumber) !== block)) {
    throw new Error("Canonical logs unavailable");
  }
  const hashes = [...new Set([...extra, ...source.filter((log) => relevant(log, chain)).map((log) => log.transactionHash)]
    .map((hash) => hash.toLowerCase() as Hex))];
  const canonical = new Set(header.transactions.map((hash) => hash.toLowerCase()));
  const observations: Matched[] = [];
  for (let offset = 0; offset < hashes.length; offset += 6) {
    lease.signal.throwIfAborted();
    const group = hashes.slice(offset, offset + 6);
    if (group.some((hash) => !canonical.has(hash.toLowerCase()))) throw new Error("Noncanonical transaction");
    const matched = await Promise.all(group.map((hash) => observedTransaction(db, chain, hash, block, header.hash, header.transactions.length)));
    observations.push(...matched);
  }
  const approved = observations.filter(({ observation }) => nativeApproval(observation));
  const [welcomeSettlement, faucetSettlement] = await Promise.all([
    verifySettlement(chain, block, approved.filter(({ faucet }) => !faucet).map(({ observation }) => observation)),
    verifyFaucetSettlement(chain, block, header.hash, canonical, approved.filter(({ faucet }) => faucet)),
  ]);
  lease.signal.throwIfAborted();
  const network = chain.config.network;
  const blockNumber = storageNumber(block);
  const timestamp = storageNumber(header.timestamp * 1000n);
  const { registrations, ruleKeys } = blockMetadata(chain, source);
  const records = observations.map(({ hash, tx, observation, action, faucet }): Receipt => {
    const { settled, evidence } = faucet ? faucetSettlement : welcomeSettlement;
    const outcome = classifyReceipt(observation, settled);
    const approval = nativeApproval(observation);
    const wallet = getAddress(tx.from);
    const record: TransactionRecord = {
      ...outcome, hash, wallet, action,
      ...(approval ? { sponsorshipPayer: faucet ? getAddress(FAUCET_SPONSOR) : chain.config.sponsor } : {}),
      feeWei: outcome.payer === "unresolved" ? null : observation.fee.toString(),
      blockNumber: String(block), timestamp,
      ...(outcome.payer === "unresolved" ? { note: "The fee could not be reconciled with available Atlantic records." } : {}),
      ...(outcome.status === "failed" && observation.success && !observation.applicationEvent
        ? { note: "The expected action event was absent from the receipt." } : {}),
    };
    return { network, hash, wallet, record, block: blockNumber, canonical_approval: approval, settlement: approval ? evidence : null };
  });
  if (registrations.length || ruleKeys.length || records.length) await lease.write(db, async (session) => {
    if (registrations.length) await db.collection<Registration>("registrations").bulkWrite(registrations.map((filter) => ({
      updateOne: { filter, update: { $setOnInsert: filter }, upsert: true },
    })), { session });
    if (ruleKeys.length) await db.collection<RuleKey>("rule_keys").bulkWrite(ruleKeys.map((filter) => ({
      updateOne: { filter, update: { $setOnInsert: filter }, upsert: true },
    })), { session });
    await writeReceipts(db, session, network, records);
  });
  return hashes;
}

async function getCursor(db: Database, network: string): Promise<bigint | null> {
  const cursor = await db.collection<{ network: string; block: number }>("cursors").findOne({ network });
  return cursor ? BigInt(cursor.block) : null;
}

async function backfill(db: Database, chain: Runtime, lease: SyncLease, finalized: bigint) {
  const network = chain.config.network;
  const start = (await getCursor(db, network) ?? (chain.config.deployBlock - 1n)) + 1n;
  if (start > finalized) return;
  const end = start + 255n < finalized ? start + 255n : finalized;
  const source = await logs(chain, applicationAddresses(chain), start, end);
  const blocks = new Map<bigint, RawLog[]>();
  for (const log of source) {
    const number = BigInt(log.blockNumber);
    if (number < start || number > end) throw new Error("Unexpected log block");
    const events = blocks.get(number);
    if (events) events.push(log);
    else blocks.set(number, [log]);
  }
  const advance = async (block: bigint) => {
    const position = storageNumber(block);
    await lease.write(db, (session) => db.collection<{ network: string; block: number }>("cursors").updateOne(
      { network }, { $setOnInsert: { network }, $max: { block: position } }, { upsert: true, session },
    ));
  };
  const ordered = [...blocks].sort(([left], [right]) => Number(left - right));
  for (const [number, events] of ordered.slice(0, 8)) {
    await indexBlock(db, chain, lease, number, events);
    await advance(number);
  }
  if (blocks.size <= 8) await advance(end);
}

async function refreshUnresolved(db: Database, chain: Runtime, lease: SyncLease) {
  // Reconcile late archive responses without rescanning previously finalized
  // history from the deployment block.
  const receipts = db.collection<Receipt>("receipts");
  const next = (after: number) => receipts.findOne({
    network: chain.config.network, canonical_approval: true, "record.payer": "unresolved", block: { $gt: after },
  }, { sort: { block: 1 }, projection: { block: 1, hash: 1, _id: 0 } });
  const start = lease.positions.unresolved_after;
  const first = await next(start) ?? (start === -1 ? null : await next(-1));
  if (!first) return;
  const second = await next(first.block);
  const receiptsToCheck = second ? [first, second] : [first];
  let failed = false;
  for (const { block, hash } of receiptsToCheck) {
    lease.signal.throwIfAborted();
    try {
      await indexBlock(db, chain, lease, BigInt(block), undefined, [hash]);
    } catch {
      failed = true;
    }
    await lease.advance("unresolved_after", block);
  }
  if (failed) throw new Error("An unresolved block could not be reconciled");
}

async function refreshMissing(db: Database, chain: Runtime, lease: SyncLease, row: WithId<Operation>) {
  const now = Date.now();
  if (row.last_attempt > now - 12_000 || await rawTransaction(chain, row.hash)) return;
  const expiry = row.expiry === undefined
    ? parseVoucherData((await decodeSignedSponsoredTransaction(row.raw)).fields.payerData).expiry
    : BigInt(row.expiry);
  const operations = db.collection<Operation>("operations");
  const pending = { _id: row._id, status: "pending" as const };
  const reject = (message: string, lastAttempt: number) => lease.write(db, (session) => operations.updateOne(
    { ...pending, last_attempt: lastAttempt },
    { $set: rejectedWithoutReceipt(row.record, message, chain.config.faucetWarmup === true, now) },
    { session },
  ));
  if (expiry > BigInt(Math.floor(now / 1000))) {
    const result = await lease.write(db, (session) => operations.updateOne(
      { ...pending, last_attempt: row.last_attempt }, { $set: { last_attempt: now } }, { session },
    ));
    lease.signal.throwIfAborted();
    if (!result.matchedCount) return;
    if (await submission(chain, row.raw, row.hash) === "refused" &&
        !await rawTransaction(chain, row.hash) && !await rawReceipt(chain, row.hash)) {
      await reject(refusedQuoteMessage, now);
    }
  } else if (now - row.updated > 600_000) {
    await reject(expiredQuoteMessage, row.last_attempt);
  }
}

async function refreshPending(db: Database, chain: Runtime, lease: SyncLease, finalized: bigint) {
  const start = lease.positions.pending_after;
  const page = (after: ObjectId | null) => db.collection<Operation>("operations").find({
    network: chain.config.network, status: "pending", ...(after ? { _id: { $gt: after } } : {}),
  }).sort({ _id: 1 }).limit(12).toArray();
  const tail = await page(start);
  const records = tail.length || !start ? tail : await page(null);
  const indexed = new Set<Hex>();
  let failed = false;
  for (const row of records) {
    lease.signal.throwIfAborted();
    try {
      if (!indexed.has(row.hash)) {
        const receipt = await rawReceipt(chain, row.hash);
        if (!receipt) await refreshMissing(db, chain, lease, row);
        else if (BigInt(receipt.blockNumber) <= finalized) {
          const hashes = await indexBlock(db, chain, lease, BigInt(receipt.blockNumber), undefined, [row.hash]);
          for (const hash of hashes) indexed.add(hash);
        }
      }
    } catch {
      failed = true;
    }
    await lease.advance("pending_after", row._id);
  }
  if (failed) throw new Error("A pending operation could not be reconciled");
}

export async function runSync(db: Database, config: Deployment, minIntervalMs = 0): Promise<"complete" | "skipped" | "retry"> {
  const signal = AbortSignal.timeout(15_000);
  const lease = await claimSyncLease(db, config.network, signal, minIntervalMs);
  if (!lease) return "skipped";
  const chain = runtime(config, signal);
  try {
    await checkChain(chain);
    const head = await finalizedBlock(chain);
    if (head.number === null) throw new Error("Finalized block unavailable");
    const tasks = [
      ["enrollments", advanceEnrollments(db, chain, head, lease)],
      ["pending transactions", refreshPending(db, chain, lease, head.number)],
      ["chain history", backfill(db, chain, lease, head.number)],
      ["archive reconciliation", refreshUnresolved(db, chain, lease)],
    ] as const;
    const results = await Promise.allSettled(tasks.map(([, task]) => task));
    const failed = tasks.filter((_, index) => results[index].status === "rejected").map(([label]) => label);
    if (!failed.length) return "complete";
    console.warn(`Atlantic sync will retry ${failed.join(", ")}.`);
    return "retry";
  } catch {
    console.warn("Could not read the finalized Atlantic head.");
    return "retry";
  } finally {
    await lease.release();
  }
}

export async function history(db: Database, chain: Runtime, wallet?: Address): Promise<TransactionRecord[]> {
  const network = chain.config.network;
  const scope = { network, ...(wallet ? { wallet } : {}) };
  const rows = await db.collection<Operation>("operations").aggregate<{ record: TransactionRecord }>([
    { $match: scope },
    { $sort: { updated: -1 } },
    { $lookup: {
      from: "receipts", localField: "hash", foreignField: "hash",
      pipeline: [{ $match: { network } }, { $project: { _id: 1 } }], as: "indexed",
    } },
    { $match: { "indexed.0": { $exists: false } } },
    { $limit: 50 },
    { $project: { record: 1, group_order: { $literal: 0 }, recent: "$updated" } },
    { $unionWith: { coll: "receipts", pipeline: [
      { $match: scope },
      { $sort: { block: -1 } },
      { $limit: 50 },
      { $project: { record: 1, group_order: { $literal: 1 }, recent: "$block" } },
    ] } },
    { $sort: { group_order: 1, recent: -1 } },
    { $limit: 50 },
  ], { readConcern: { level: "snapshot" } }).toArray();
  return rows.map(({ record }) => record);
}

export async function transactionRecord(db: Database, chain: Runtime, hash: Hex): Promise<TransactionRecord | null> {
  const filter = { network: chain.config.network, hash: hash.toLowerCase() as Hex };
  const options = { projection: { record: 1, _id: 0 } };
  const queued = await db.collection<Operation>("operations").findOne(filter, options);
  const indexed = await db.collection<Receipt>("receipts").findOne(filter, options);
  return indexed?.record ?? queued?.record ?? null;
}

async function sponsorRules(db: Database, chain: Runtime, finalized: bigint): Promise<AdminData["rules"]> {
  const { network, sponsor, onboarding } = chain.config;
  const indexed = await db.collection<RuleKey>("rule_keys").find({ network }).sort({ target: 1, selector: 1 }).limit(100).toArray();
  const unindexed = Object.values(actionFunctions)
    .filter(({ selector }) => !indexed.some((key) => same(key.target, onboarding) && same(key.selector, selector)))
    .map(({ selector }) => ({ target: onboarding, selector, discovered: false }));
  const keys = [
    ...indexed.map(({ target, selector }) => ({ target, selector, discovered: true })),
    ...unindexed,
  ];
  const rules = await Promise.all(keys.map(async ({ target, selector, discovered }) => {
    const [gasLimit, feeLimit, enabled] = await chain.client.readContract({
      address: sponsor, abi: sponsorAbi, functionName: "rules", args: [target, selector], blockNumber: finalized,
    });
    if (!discovered && gasLimit === 0n && feeLimit === 0n && !enabled) return null;
    return { target, selector, enabled, gasLimit: String(gasLimit), feeCapWei: String(feeLimit) };
  }));
  return rules.filter((rule) => rule !== null);
}

export async function adminData(db: Database, chain: Runtime, wallet: Address): Promise<AdminData> {
  await checkChain(chain);
  const { sponsor, network, registry } = chain.config;
  const finalized = (await finalizedBlock(chain)).number;
  const read = (functionName: "owner" | "globalBudgetWei" | "allocatedWei" | "demoBudgetWei" | "demoAllocatedWei" | "paused") =>
    chain.client.readContract({ address: sponsor, abi: sponsorAbi, functionName, blockNumber: finalized });
  const owner = await read("owner") as Address;
  if (!isAddressEqual(wallet, owner)) throw new ApiError(403, "owner_required", "Connect the sponsor owner wallet.");
  const [lockedWei, feeCapWei, globalBudgetWei, allocatedWei, demoBudgetWei, demoAllocatedWei, paused, rules, indexed, onboarded, cursor, records] = await Promise.all([
    lockedBalance(chain, finalized),
    chain.client.readContract({ address: registry, abi: registryAbi, functionName: "maxGasPriceOf", args: [sponsor], blockNumber: finalized }),
    read("globalBudgetWei"), read("allocatedWei"), read("demoBudgetWei"), read("demoAllocatedWei"), read("paused"),
    sponsorRules(db, chain, finalized),
    db.collection<Receipt>("receipts").find({ network }, { projection: { record: 1, canonical_approval: 1, _id: 0 } }).toArray(),
    db.collection<Registration>("registrations").countDocuments({ network }),
    getCursor(db, network),
    history(db, chain),
  ]);
  let approvedCount = 0, confirmedSucceeded = 0, confirmedFailed = 0, senderPaidFailed = 0, unresolvedCount = 0;
  let verifiedSpend = 0n;
  const byWallet = new Map<Address, AdminData["wallets"][number]>();
  const byDate = new Map<string, AdminData["spending"][number]>();
  for (const { record, canonical_approval } of indexed) {
    if (record.payer === "unresolved") unresolvedCount++;
    if (record.status !== "confirmed" && record.payer === "sender") senderPaidFailed++;
    if (!canonical_approval || same(record.sponsorshipPayer, FAUCET_SPONSOR)) continue;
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
  return {
    sponsor, owner, finalizedBlock: String(finalized), indexedBlock: cursor === null ? null : String(cursor),
    lockedWei: String(lockedWei), feeCapWei: String(feeCapWei), globalBudgetWei: String(globalBudgetWei),
    allocatedWei: String(allocatedWei), demoBudgetWei: String(demoBudgetWei), demoAllocatedWei: String(demoAllocatedWei), paused: Boolean(paused),
    approvedCount, confirmedSucceeded, confirmedFailed, senderPaidFailed, onboardedWallets: onboarded,
    verifiedSpendWei: String(verifiedSpend), unresolvedCount, wallets: [...byWallet.values()], history: records,
    spending: [...byDate.values()].sort((one, two) => one.date.localeCompare(two.date)), rules,
  };
}
