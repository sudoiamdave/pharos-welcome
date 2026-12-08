import type { DatabaseSync } from "node:sqlite";
import { encodeFunctionData, isAddressEqual, type Address, type Hex } from "viem";
import { actionFunctions, onboardingAbi, registryAbi, sponsorAbi } from "../lib/contracts";
import type { ActionId, SponsorQuote, TransactionRecord, WalletStatus } from "../lib/model";
import { decodeSignedSponsoredTransaction, nativeSigningHash, serializeNativeFields } from "../lib/native";
import { ATLANTIC_CHAIN_ID } from "../lib/network";
import { issueVoucher, paymentContext } from "../lib/voucher";
import { checkChain, exists, finalizedBlock, lockedBalance, quota, submission, tag, type Runtime } from "./chain";
import { inTransaction } from "./db";
import { activationStatus } from "./enrollment";
import { ApiError } from "./http";
import { history, scheduleSync } from "./indexer";

const actions = ["register", "claimBadge"] as const;

export function actionInput(value: unknown): ActionId {
  if (value === "register" || value === "claimBadge") return value;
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

export function vaultSupportsSponsorship({ locked, maxPrice, pending, minimum, verifiedFeeCap }: {
  locked: bigint; maxPrice: bigint; pending: bigint; minimum: bigint | null; verifiedFeeCap: bigint | null;
}) {
  return minimum !== null && minimum > 0n && locked >= minimum && pending === 0n &&
    verifiedFeeCap !== null && maxPrice > 0n && maxPrice === verifiedFeeCap;
}

async function pool(chain: Runtime, blockNumber: bigint) {
  const { sponsor, registry, vaultMinimum, vaultFeeCap } = chain.config;
  const [locked, maxPrice, pending, paused, issuer] = await Promise.all([
    lockedBalance(chain, blockNumber),
    chain.client.readContract({ address: registry, abi: registryAbi, functionName: "maxGasPriceOf", args: [sponsor], blockNumber }),
    chain.client.readContract({ address: registry, abi: registryAbi, functionName: "withdrawalOf", args: [sponsor], blockNumber }),
    chain.client.readContract({ address: sponsor, abi: sponsorAbi, functionName: "paused", blockNumber }),
    chain.client.readContract({ address: sponsor, abi: sponsorAbi, functionName: "issuer", blockNumber }),
  ]);
  return {
    maxPrice, usable: vaultSupportsSponsorship({
      locked, maxPrice, pending: pending[0], minimum: vaultMinimum, verifiedFeeCap: vaultFeeCap,
    }) && !paused && !!chain.config.issuer && isAddressEqual(issuer, chain.config.issuer.address),
  };
}

function onboardingState(chain: Runtime, address: Address, blockNumber?: bigint) {
  const read = (functionName: "registered" | "hasBadge") => chain.client.readContract({
    address: chain.config.onboarding, abi: onboardingAbi, functionName, args: [address], blockNumber,
  });
  return Promise.all([read("registered"), read("hasBadge")]);
}

function ruleFor(chain: Runtime, action: ActionId, blockNumber: bigint) {
  return chain.client.readContract({
    address: chain.config.sponsor, abi: sponsorAbi, functionName: "rules",
    args: [chain.config.onboarding, actionFunctions[action].selector], blockNumber,
  });
}

export async function walletStatus(db: DatabaseSync, chain: Runtime, address: Address): Promise<WalletStatus> {
  await checkChain(chain);
  scheduleSync(db, chain);
  const head = await finalizedBlock(chain);
  const at = head.number;
  const [balance, active, [registered, hasBadge], walletQuota, sponsorPool, activation, configuredRules] = await Promise.all([
    chain.client.getBalance({ address, blockNumber: at }), exists(chain, address, tag(at)),
    onboardingState(chain, address, at),
    quota(chain, address, at), pool(chain, at), activationStatus(db, chain, address),
    Promise.all(actions.map(async (action) => ruleFor(chain, action, at))),
  ]);
  const [limit, used, , reserved, enabled] = walletQuota;
  const remaining = Math.max(0, limit - used);
  const base = head.baseFeePerGas ?? 0n;
  let eligibility: WalletStatus["eligibility"] = "eligible";
  if (activation && activation.phase !== "complete") eligibility = activation.phase === "failed" ? "unavailable" : "activation-required";
  else if (!active) eligibility = "activation-required";
  else if (!limit) eligibility = "invite-required";
  else if (remaining === 0 || reserved === 0n) eligibility = "exhausted";
  else if (!enabled || !sponsorPool.usable || sponsorPool.maxPrice < base || base <= 0n) eligibility = "unavailable";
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
    remaining, limit, used, eligibility, actions: availability, activation, history: history(db, chain, address),
  };
}

export async function prepare(db: DatabaseSync, chain: Runtime, wallet: Address, action: ActionId): Promise<SponsorQuote> {
  const state = await walletStatus(db, chain, wallet);
  const available = state.actions.find(({ id }) => id === action);
  if (!available?.eligible) throw new ApiError(409, "action_unavailable", available?.reason ?? "This action is unavailable.");
  const issuer = chain.config.issuer;
  if (!issuer) throw new ApiError(503, "issuer_unavailable", "The voucher signer has not been configured.");
  const latest = await chain.client.getBlock({ blockTag: "latest" });
  const [walletNonce, sponsorPool, [gasLimit, ruleFeeCap, enabled]] = await Promise.all([
    chain.client.getTransactionCount({ address: wallet, blockTag: "pending" }),
    pool(chain, latest.number), ruleFor(chain, action, latest.number),
  ]);
  const maxFeePerGas = latest.baseFeePerGas ?? 0n;
  if (!sponsorPool.usable || !enabled || maxFeePerGas <= 0n || maxFeePerGas > ruleFeeCap || maxFeePerGas > sponsorPool.maxPrice) {
    throw new ApiError(409, "sponsor_unavailable", "The current Atlantic fee is outside the sponsor policy.");
  }
  const data = encodeFunctionData({ abi: onboardingAbi, functionName: actionFunctions[action].name });
  try {
    await chain.client.call({ account: wallet, to: chain.config.onboarding, data, gas: gasLimit });
  } catch {
    throw new ApiError(409, "preflight_failed", "Atlantic could not simulate this action. Refresh the wallet and try again.");
  }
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
  const network = chain.config.network;
  db.prepare("DELETE FROM quotes WHERE expiry <= ?").run(Math.floor(Date.now() / 1000));
  db.prepare("INSERT OR IGNORE INTO quotes VALUES (?, ?, ?, ?, ?, ?)").run(
    network, nativeSigningHash(fields), wallet, action, expiresAt, String(walletNonce),
  );
  return { transaction: { ...serializeNativeFields(fields), to: context.to }, expiresAt };
}

export async function broadcast(db: DatabaseSync, chain: Runtime, wallet: Address, raw: Hex): Promise<{ hash: Hex }> {
  await checkChain(chain);
  let decoded: Awaited<ReturnType<typeof decodeSignedSponsoredTransaction>>;
  try {
    decoded = await decodeSignedSponsoredTransaction(raw);
  } catch {
    throw new ApiError(400, "invalid_transaction", "Sign a valid native Pharos transaction.");
  }
  const { fields, sender, hash } = decoded;
  const { network, sponsor, onboarding } = chain.config;
  if (!fields.to || fields.chainId !== ATLANTIC_CHAIN_ID || !isAddressEqual(fields.to, onboarding) ||
      !isAddressEqual(fields.payer, sponsor) || !isAddressEqual(sender, wallet)) {
    throw new ApiError(403, "transaction_mismatch", "The signed transaction does not match this wallet and deployment.");
  }
  const now = Date.now();
  const existing = db.prepare("SELECT status FROM operations WHERE network=? AND hash=? AND wallet=?").get(network, hash, wallet);
  if (existing) {
    if (existing.status === "rejected") throw new ApiError(422, "rpc_rejected", "Atlantic rejected this request. Prepare a new quote.");
    scheduleSync(db, chain);
    return { hash };
  }
  const quote = db.prepare("SELECT action FROM quotes WHERE network=? AND digest=? AND wallet=? AND expiry>?")
    .get(network, nativeSigningHash(fields), wallet, Math.floor(now / 1000));
  if (!quote) throw new ApiError(409, "quote_expired", "Prepare a fresh sponsorship quote and sign it again.");
  const record: TransactionRecord = {
    hash, wallet, action: actionInput(quote.action), status: "pending", payer: "unresolved",
    feeWei: null, blockNumber: null, timestamp: null,
  };
  const inserted = inTransaction(db, () => db.prepare(`INSERT OR IGNORE INTO operations
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`).run(
    network, hash, wallet, record.action, raw, String(fields.nonce), JSON.stringify(record), now, now,
  ));
  if (!inserted.changes) {
    if (db.prepare("SELECT 1 FROM operations WHERE network=? AND hash=?").get(network, hash)) return { hash };
    throw new ApiError(409, "transaction_in_progress", "Wait for the wallet's current transaction.");
  }
  const sent = await submission(chain, raw, hash);
  if (sent === "refused") {
    const rejected = { ...record, status: "rejected", note: "The RPC rejected this request before a receipt was available." };
    db.prepare("UPDATE operations SET status='rejected',record=? WHERE network=? AND hash=? AND status='pending'")
      .run(JSON.stringify(rejected), network, hash);
    throw new ApiError(422, "rpc_rejected", "Atlantic rejected this request. Refresh the wallet before retrying.");
  }
  scheduleSync(db, chain);
  return { hash };
}
