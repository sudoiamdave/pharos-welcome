import { randomUUID } from "node:crypto";
import { concatHex, encodeFunctionData, isAddressEqual, keccak256, type Address, type Hex } from "viem";
import { actionFunctions, onboardingAbi, playgroundAbi, playgroundCall, sponsorAbi } from "../lib/contracts";
import type { ActionId, SponsorQuote, TransactionRecord, WalletStatus } from "../lib/model";
import { decodeSignedSponsoredTransaction, nativeSigningHash, serializeNativeFields, type NativeFields } from "../lib/native";
import { ATLANTIC_CHAIN_ID, FAUCET_SPONSOR } from "../lib/network";
import { issueVoucher, paymentContext } from "../lib/voucher";
import { checkChain, exists, finalizedBlock, quota, rawReceipt, rawTransaction, submission, tag, type Runtime } from "./chain";
import { isDuplicateKey, type Database } from "./db";
import { activationStatus, warmupActivationIssue } from "./enrollment";
import { faucetAvailable, faucetActionGas } from "./faucet-sponsor";
import { ApiError } from "./http";
import { history } from "./indexer";
import { sponsorAvailable } from "./sponsor-pool";

const actions = ["register", "claimBadge"] as const;
const maxWarmupSubmissions = 3;

type Quote = {
  network: string; digest: Hex; wallet: Address; action: ActionId;
  expiry: number; expiresAt: Date; nonce: string; quoteId?: string;
};

type Operation = {
  network: string; hash: Hex; wallet: Address; action: ActionId; raw: Hex;
  nonce: string; expiry?: number; record: TransactionRecord; status: TransactionRecord["status"];
  updated: number; last_attempt: number;
  quoteId?: string; submissions?: number; refusedBeforeInclusion?: true;
};

type SignedTransaction = Awaited<ReturnType<typeof decodeSignedSponsoredTransaction>>;

export function actionInput(value: unknown): ActionId {
  if (value === "register" || value === "claimBadge" || value === "runTest") return value;
  throw new ApiError(400, "invalid_action", "Select a supported onboarding action.");
}

export function setupWallet(address: Address): WalletStatus {
  return {
    configured: false, chainId: ATLANTIC_CHAIN_ID, address, balanceWei: null, active: false, registered: false,
    hasBadge: false, remaining: 0, limit: 0, used: 0, eligibility: "setup",
    actions: actions.map((id) => ({ id, eligible: false, reason: "The Atlantic deployment is awaiting configuration." })),
    history: [],
  };
}

function onboardingState(chain: Runtime, address: Address, blockNumber?: bigint) {
  const read = (functionName: "registered" | "hasBadge") => chain.client.readContract({
    address: chain.config.onboarding, abi: onboardingAbi, functionName, args: [address], blockNumber,
  });
  return Promise.all([read("registered"), read("hasBadge")]);
}

function ruleFor(chain: Runtime, action: keyof typeof actionFunctions, blockNumber: bigint) {
  return chain.client.readContract({
    address: chain.config.sponsor, abi: sponsorAbi, functionName: "rules",
    args: [chain.config.onboarding, actionFunctions[action].selector], blockNumber,
  });
}

async function playgroundAllowance(chain: Runtime, target: Address, wallet: Address, blockNumber: bigint) {
  const contract = { address: target, abi: playgroundAbi, blockNumber } as const;
  const [limit, used] = await Promise.all([
    chain.client.readContract({ ...contract, functionName: "MAX_CALLS_PER_WALLET" }),
    chain.client.readContract({ ...contract, functionName: "actionsUsed", args: [wallet] }),
  ]);
  return { limit, used, remaining: Math.max(0, limit - used) };
}

async function warmupStatus(db: Database, chain: Runtime, address: Address, head: Awaited<ReturnType<typeof finalizedBlock>>): Promise<WalletStatus> {
  const at = head.number;
  const [balance, active, [registered, hasBadge], attempt, ready, records, code] = await Promise.all([
    chain.client.getBalance({ address, blockNumber: at }), exists(chain, address, tag(at)), onboardingState(chain, address, at),
    activationStatus(db, chain, address), faucetAvailable(chain, head), history(db, chain, address),
    chain.client.getCode({ address, blockNumber: at }),
  ]);
  const activation = active && attempt?.phase === "failed" && !attempt.fundingHash ? undefined : attempt;
  const awaitingActivation = activation && activation.phase !== "complete";
  const playgroundTarget = chain.config.playground;
  const playground = registered && playgroundTarget ? await playgroundAllowance(chain, playgroundTarget, address, at).catch(() => {
    console.warn("Could not read the Atlantic test contract allowance.");
    return undefined;
  }) : undefined;
  const limit = Number(registered || (active && !awaitingActivation));
  const used = Number(registered);
  let eligibility: WalletStatus["eligibility"] = "eligible";
  let reason: string | undefined;
  if (registered && (!playgroundTarget || playground?.remaining === 0)) {
    eligibility = "exhausted";
    reason = playground ? "This wallet has used its test calls." : "This wallet has already registered.";
  } else if (registered && !playground) {
    eligibility = "unavailable";
    reason = "The test contract is temporarily unavailable.";
  } else if (awaitingActivation) {
    eligibility = activation.phase === "failed" ? "unavailable" : "activation-required";
    reason = "Finish activating this wallet before registering.";
  } else if (code && code !== "0x") {
    eligibility = "unavailable";
    reason = "Use a dedicated Atlantic signing wallet.";
  } else if (!ready) {
    eligibility = "unavailable";
    reason = "FaucetSponsor is temporarily unavailable.";
  } else if (!active) {
    const issue = balance === 0n ? await warmupActivationIssue(db, chain, head) : "Wait for Atlantic to confirm your wallet activation.";
    eligibility = issue ? "unavailable" : "activation-required";
    reason = issue ?? "Activate this wallet once to register.";
  }
  const registrationReason = registered ? "This wallet has already registered." : reason;
  const playgroundReason = registered ? reason : "Register this wallet before running the test.";
  return {
    configured: true, chainId: ATLANTIC_CHAIN_ID, address, balanceWei: String(balance), active, registered, hasBadge,
    remaining: limit - used, limit, used, eligibility, activation, playground, history: records, sponsorshipMode: "faucet-warmup",
    actions: [
      { id: "register", eligible: !registrationReason, ...(registrationReason ? { reason: registrationReason } : {}) },
      { id: "claimBadge", eligible: false, reason: "Badge claims require WelcomeSponsor." },
      ...(playgroundTarget ? [{ id: "runTest" as const, eligible: !playgroundReason,
        ...(playgroundReason ? { reason: playgroundReason } : {}) }] : []),
    ],
  };
}

export async function walletStatus(db: Database, chain: Runtime, address: Address): Promise<WalletStatus> {
  await checkChain(chain);
  const head = await finalizedBlock(chain);
  if (chain.config.faucetWarmup) return warmupStatus(db, chain, address, head);
  const at = head.number;
  const [balance, active, [registered, hasBadge], walletQuota, ready, activation, configuredRules, records] = await Promise.all([
    chain.client.getBalance({ address, blockNumber: at }), exists(chain, address, tag(at)),
    onboardingState(chain, address, at),
    quota(chain, address, at), sponsorAvailable(chain, head), activationStatus(db, chain, address),
    Promise.all(actions.map(async (action) => ruleFor(chain, action, at))),
    history(db, chain, address),
  ]);
  const [limit, used, , reserved, enabled] = walletQuota;
  const remaining = Math.max(0, limit - used);
  const base = head.baseFeePerGas ?? 0n;
  let eligibility: WalletStatus["eligibility"] = "eligible";
  if (activation && activation.phase !== "complete") eligibility = activation.phase === "failed" ? "unavailable" : "activation-required";
  else if (!ready) eligibility = "unavailable";
  else if (!active) eligibility = "activation-required";
  else if (!limit) eligibility = "invite-required";
  else if (remaining === 0 || reserved === 0n) eligibility = "exhausted";
  else if (!enabled) eligibility = "unavailable";
  const availability = actions.map((id, index) => {
    const [gasLimit, feeCap, allowed] = configuredRules[index];
    let reason: string | undefined;
    if (id === "register" && registered) reason = "This wallet has already registered.";
    else if (id === "claimBadge" && hasBadge) reason = "This wallet has already claimed its welcome badge.";
    else if (id === "claimBadge" && !registered) reason = "Register this wallet before claiming a welcome badge.";
    else if (eligibility !== "eligible") reason = "Sponsorship is unavailable for this wallet right now.";
    else if (!allowed || feeCap < base || gasLimit === 0n || gasLimit * base > reserved) reason = "This action is outside the current sponsorship policy.";
    return { id, eligible: !reason, ...(reason ? { reason } : {}) };
  });
  return {
    configured: true, chainId: ATLANTIC_CHAIN_ID, address, balanceWei: String(balance), active, registered, hasBadge,
    remaining, limit, used, eligibility, actions: availability, activation, history: records, sponsorshipMode: "welcome",
  };
}

async function simulateAction(chain: Runtime, wallet: Address, to: Address, data: Hex, gas: bigint) {
  try {
    await chain.client.call({ account: wallet, to, data, gas });
  } catch {
    throw new ApiError(409, "preflight_failed", "Atlantic could not simulate this action. Refresh the wallet and try again.");
  }
}

function quoteDigest(fields: NativeFields, wallet: Address, warmup: boolean) {
  const digest = nativeSigningHash(fields);
  return warmup ? keccak256(concatHex([wallet, digest])) : digest;
}

async function storeQuote(db: Database, chain: Runtime, wallet: Address, action: ActionId, fields: NativeFields, expiry: number): Promise<SponsorQuote> {
  const network = chain.config.network;
  const warmup = chain.config.faucetWarmup === true;
  const expiration = { expiry, expiresAt: new Date(expiry * 1000) };
  const identity = { wallet, action, nonce: String(fields.nonce) };
  await db.collection<Quote>("quotes").updateOne({ network, digest: quoteDigest(fields, wallet, warmup) },
    warmup
      ? { $setOnInsert: identity, $set: { ...expiration, quoteId: randomUUID() } }
      : { $setOnInsert: { ...identity, ...expiration } },
    { upsert: true });
  return { transaction: { ...serializeNativeFields(fields), to: fields.to }, expiresAt: expiry };
}

async function prepareWarmup(db: Database, chain: Runtime, wallet: Address, action: "register" | "runTest"): Promise<SponsorQuote> {
  const to = action === "runTest" ? chain.config.playground : chain.config.onboarding;
  if (!to) throw new ApiError(409, "action_unavailable", "The test contract is not configured.");
  const latest = await chain.client.getBlock({ blockTag: "latest" });
  const maxFeePerGas = latest.baseFeePerGas ?? 0n;
  const [nonce, ready, active, code] = await Promise.all([
    chain.client.getTransactionCount({ address: wallet, blockTag: "pending" }), faucetAvailable(chain, latest),
    exists(chain, wallet, tag(latest.number)),
    chain.client.getCode({ address: wallet, blockNumber: latest.number }),
  ]);
  if (!ready || !active || (code && code !== "0x")) {
    throw new ApiError(409, "sponsor_unavailable", "FaucetSponsor cannot cover this transaction right now.");
  }
  const data = action === "runTest" ? playgroundCall.selector : actionFunctions.register.selector;
  await simulateAction(chain, wallet, to, data, faucetActionGas);
  const fields: NativeFields = {
    chainId: ATLANTIC_CHAIN_ID, nonce: BigInt(nonce), maxPriorityFeePerGas: 0n, maxFeePerGas, gasLimit: faucetActionGas,
    to, value: 0n, data, payer: FAUCET_SPONSOR, payerData: "0x",
  };
  const policy = await chain.client.simulateContract({
    address: FAUCET_SPONSOR, abi: sponsorAbi, functionName: "willPay", account: wallet,
    args: [paymentContext(fields, wallet)],
  }).catch(() => null);
  if (!policy?.result) throw new ApiError(409, "policy_rejected", "FaucetSponsor declined this transaction.");
  return storeQuote(db, chain, wallet, action, fields, Math.floor(Date.now() / 1000) + 90);
}

export async function prepare(db: Database, chain: Runtime, wallet: Address, action: ActionId): Promise<SponsorQuote> {
  const state = await walletStatus(db, chain, wallet);
  const available = state.actions.find(({ id }) => id === action);
  if (!available?.eligible) throw new ApiError(409, "action_unavailable", available?.reason ?? "This action is unavailable.");
  if (action === "runTest" || (action === "register" && chain.config.faucetWarmup)) {
    const pending = await db.collection<Operation>("operations").findOne({ network: chain.config.network, wallet, status: "pending" });
    if (pending) throw new ApiError(409, "transaction_in_progress", "Wait for the wallet's current transaction.");
    return prepareWarmup(db, chain, wallet, action);
  }
  const issuer = chain.config.issuer;
  if (!issuer) throw new ApiError(503, "issuer_unavailable", "The voucher signer has not been configured.");
  const latest = await chain.client.getBlock({ blockTag: "latest" });
  const [walletNonce, ready, [gasLimit, ruleFeeCap, enabled]] = await Promise.all([
    chain.client.getTransactionCount({ address: wallet, blockTag: "pending" }),
    sponsorAvailable(chain, latest), ruleFor(chain, action, latest.number),
  ]);
  const maxFeePerGas = latest.baseFeePerGas ?? 0n;
  if (!ready || !enabled || maxFeePerGas > ruleFeeCap) {
    throw new ApiError(409, "sponsor_unavailable", "The current Atlantic fee is outside the sponsor policy.");
  }
  const data = encodeFunctionData({ abi: onboardingAbi, functionName: actionFunctions[action].name });
  await simulateAction(chain, wallet, chain.config.onboarding, data, gasLimit);
  const context = {
    chainId: ATLANTIC_CHAIN_ID, nonce: BigInt(walletNonce), maxPriorityFeePerGas: 0n, maxFeePerGas, gasLimit,
    to: chain.config.onboarding, value: 0n, data, payer: chain.config.sponsor,
  };
  const expiresAt = Math.floor(Date.now() / 1000) + 90;
  const fields = { ...context, payerData: await issueVoucher(context, wallet, BigInt(expiresAt), issuer) };
  const permitted = await chain.client.readContract({
    address: chain.config.sponsor, abi: sponsorAbi, functionName: "canPay", args: [paymentContext(fields, wallet)],
  });
  if (!permitted) throw new ApiError(409, "policy_rejected", "The sponsor policy rejected this quote. Refresh to see the latest allowance.");
  return storeQuote(db, chain, wallet, action, fields, expiresAt);
}

function checkPreviousSubmission(existing: Operation | null, warmup: boolean) {
  if (existing?.status === "rejected" && (!warmup || !existing.refusedBeforeInclusion ||
      (existing.submissions ?? 1) >= maxWarmupSubmissions)) {
    throw new ApiError(422, "rpc_rejected", warmup
      ? "Atlantic rejected this transaction." : "Atlantic rejected this request. Prepare a new quote.");
  }
  return existing;
}

async function recordSubmission(
  db: Database, chain: Runtime, wallet: Address, raw: Hex, { fields, hash }: SignedTransaction,
) {
  const { network, playground } = chain.config;
  const warmup = chain.config.faucetWarmup === true;
  const operations = db.collection<Operation>("operations");
  const lookup = { network, hash, wallet };
  const existing = checkPreviousSubmission(await operations.findOne(lookup), warmup);
  if (existing && existing.status !== "rejected") return null;

  const digest = quoteDigest(fields, wallet, warmup);
  try {
    return await db.transaction(warmup ? `warmup-registration:${network}:${wallet}` : null, async (session) => {
      const previous = existing || warmup ? checkPreviousSubmission(await operations.findOne(lookup, { session }), warmup) : null;
      if (previous && previous.status !== "rejected") return null;
      const now = Date.now();
      const quote = await db.collection<Quote>("quotes").findOne({
        network, digest, wallet, expiry: { $gt: Math.floor(now / 1000) },
      }, { session, projection: { action: 1, expiry: 1, quoteId: 1 } });
      if (!quote) throw new ApiError(409, "quote_expired", "Prepare a fresh sponsorship quote and sign it again.");
      if (warmup) {
        const pending = await operations.findOne({ network, wallet, status: "pending" }, { session, projection: { _id: 1 } });
        if (pending) throw new ApiError(409, "transaction_in_progress", "Wait for the wallet's current transaction.");
        if (quote.action === "register" && await operations.findOne({ network, wallet, action: "register", status: "confirmed" }, { session })) {
          throw new ApiError(409, "action_unavailable", "This wallet has already registered.");
        }
      }
      if (previous && (!quote.quoteId || quote.quoteId === previous.quoteId)) {
        throw new ApiError(422, "rpc_rejected", "Atlantic rejected this request. Prepare a fresh sponsorship quote to retry.");
      }
      if (quote.action === "runTest" && playground) {
        // The allowance may have changed since signing. Recheck while this wallet's submissions are serialized.
        await simulateAction(chain, wallet, playground, fields.data, fields.gasLimit);
      }
      const record: TransactionRecord = {
        hash, wallet, action: actionInput(quote.action), status: "pending", payer: "unresolved",
        feeWei: null, blockNumber: null, timestamp: null,
      };
      const submissions = previous ? previous.submissions ?? 1 : 0;
      const pending = {
        action: quote.action, raw, nonce: String(fields.nonce), expiry: quote.expiry, record,
        status: "pending" as const, updated: now, last_attempt: now,
        ...(warmup ? { quoteId: quote.quoteId, submissions: submissions + 1 } : {}),
      };
      if (previous) await operations.updateOne(lookup, { $set: pending, $unset: { refusedBeforeInclusion: "" } }, { session });
      else await operations.insertOne({ ...lookup, ...pending }, { session });
      return { record, retried: !!previous };
    });
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const existing = checkPreviousSubmission(await operations.findOne(lookup), warmup);
    if (existing && existing.status !== "rejected") return null;
    throw new ApiError(409, "transaction_in_progress", "Wait for the wallet's current transaction.");
  }
}

export async function broadcast(db: Database, chain: Runtime, wallet: Address, raw: Hex): Promise<{ hash: Hex }> {
  await checkChain(chain);
  let decoded: SignedTransaction;
  try {
    decoded = await decodeSignedSponsoredTransaction(raw);
  } catch {
    throw new ApiError(400, "invalid_transaction", "Sign a valid native Pharos transaction.");
  }
  const { fields, sender, hash } = decoded;
  const { network, sponsor, onboarding, playground } = chain.config;
  const warmup = chain.config.faucetWarmup === true;
  const payer = warmup ? FAUCET_SPONSOR : sponsor;
  const testCall = warmup && playground && fields.to && isAddressEqual(fields.to, playground) && fields.data === playgroundCall.selector;
  if (!fields.to || fields.chainId !== ATLANTIC_CHAIN_ID || (!isAddressEqual(fields.to, onboarding) && !testCall) ||
      !isAddressEqual(fields.payer, payer) || !isAddressEqual(sender, wallet)) {
    throw new ApiError(403, "transaction_mismatch", "The signed transaction does not match this wallet and deployment.");
  }
  const pending = await recordSubmission(db, chain, wallet, raw, decoded);
  if (!pending || (pending.retried && (await rawTransaction(chain, hash) || await rawReceipt(chain, hash)))) return { hash };

  const sent = await submission(chain, raw, hash);
  if (sent === "refused") {
    if (await rawTransaction(chain, hash) || await rawReceipt(chain, hash)) return { hash };
    const rejected: TransactionRecord = { ...pending.record, status: "rejected", note: "The RPC rejected this request before a receipt was available." };
    const result = await db.collection<Operation>("operations").updateOne({ network, hash, wallet, status: "pending" }, {
      $set: { status: rejected.status, record: rejected, ...(warmup ? { refusedBeforeInclusion: true } : {}) },
    });
    if (result.matchedCount) throw new ApiError(422, "rpc_rejected", "Atlantic rejected this request. Refresh the wallet before retrying.");
  }
  return { hash };
}
