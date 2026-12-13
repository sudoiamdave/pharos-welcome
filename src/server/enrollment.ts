import type { ClientSession, ObjectId } from "mongodb";
import { encodeFunctionData, isAddressEqual, keccak256, type Address, type Hex } from "viem";
import { onboardingAbi, sponsorAbi } from "../lib/contracts";
import type { ActivationState } from "../lib/model";
import { ATLANTIC_CHAIN_ID } from "../lib/network";
import { buildSweep, verifySweep } from "./activation-quote";
import { checkChain, exists, finalizedBlock, isHash, quota, rawReceipt, rawTransaction, submission, tag, type Runtime } from "./chain";
import type { Database } from "./db";
import { faucetAvailable } from "./faucet-sponsor";
import { ApiError } from "./http";
import { hashText } from "./session";
import { sponsorAvailable } from "./sponsor-pool";
import type { SyncLease } from "./sync-lease";

type Sweep = NonNullable<ActivationState["sweep"]>;
type FinalizedHead = { number: bigint; hash: Hex };
type Purpose = "fund" | "warmup-fund" | "enroll";
type Enrollment = {
  network: string; wallet: Address; invite: string; funded: number; grant: string; sweep: string | null;
  sweep_hash: Hex | null; sweep_raw: Hex | null; sweep_excess: string | null; completed: number;
};
type OperatorOperation = {
  network: string; wallet: Address; purpose: Purpose; sender: Address; nonce: number; raw: Hex; hash: Hex;
};
const transferGas = 21_000n;
const activationFundsMessage = "There isn't enough available PHRS for a new activation grant. Already-active wallets can still register.";

function validateGrant(grant: bigint, price: bigint | null): asserts price is bigint {
  if (!price || price <= 0n) throw new ApiError(503, "fee_unavailable", "Atlantic did not report a base fee.");
  if (grant <= transferGas * price || grant > 10_000_000_000_000_000n) {
    throw new ApiError(503, "invalid_grant", "The activation grant must cover the return transfer and fit within 0.01 PHRS.");
  }
}

const enrollmentNetwork = ({ config }: Runtime) => config.faucetWarmup ? `${config.network}:faucet-warmup` : config.network;
const fundingPurpose = ({ config }: Runtime): Purpose => config.faucetWarmup ? "warmup-fund" : "fund";

function load(db: Database, chain: Runtime, wallet: Address) {
  return db.collection<Enrollment>("enrollment").findOne({ network: enrollmentNetwork(chain), wallet });
}

function operation(db: Database, chain: Runtime, wallet: Address, purpose: Purpose) {
  return db.collection<OperatorOperation>("operator_operations").findOne({ network: chain.config.network, wallet, purpose });
}

async function operatorWallet(chain: Runtime) {
  const signer = chain.config.operator;
  if (!signer) throw new ApiError(503, "operator_unavailable", "The demo operator has not been configured.");
  await checkChain(chain);
  const [code, enroller] = await Promise.all([
    chain.client.getCode({ address: signer.address }),
    chain.client.readContract({ address: chain.config.sponsor, abi: sponsorAbi, functionName: "enroller" }),
  ]);
  if ((code && code !== "0x") || !isAddressEqual(enroller, signer.address)) {
    throw new ApiError(503, "operator_unavailable", "The configured operator must be the demo enroller and a plain wallet.");
  }
  return signer;
}

async function receiptState(chain: Runtime, hash: Hex, head: FinalizedHead): Promise<"pending" | "success" | "failed"> {
  const receipt = await rawReceipt(chain, hash);
  if (!receipt) return "pending";
  const unavailable = () => new ApiError(503, "activation_receipt_unavailable", "Could not verify the activation receipt. Check wallet status again.");
  if (!isHash(receipt.transactionHash) || receipt.transactionHash.toLowerCase() !== hash.toLowerCase() ||
      !isHash(receipt.blockHash) || typeof receipt.blockNumber !== "string" || !/^0x[0-9a-f]+$/i.test(receipt.blockNumber) ||
      (receipt.status !== "0x1" && receipt.status !== "0x0")) throw unavailable();
  const blockNumber = BigInt(receipt.blockNumber);
  if (blockNumber > head.number) return "pending";
  const canonical = blockNumber === head.number ? head : await chain.client.getBlock({ blockNumber });
  if (canonical.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) throw unavailable();
  return receipt.status === "0x1" ? "success" : "failed";
}

async function prepareOperation(db: Database, chain: Runtime, lease: SyncLease, wallet: Address, purpose: Purpose, grant: bigint) {
  const signer = await operatorWallet(chain);
  const [nonce, block] = await Promise.all([
    chain.client.getTransactionCount({ address: signer.address, blockTag: "pending" }),
    chain.client.getBlock({ blockTag: "latest" }),
  ]);
  const price = block.baseFeePerGas;
  if (!price || price <= 0n) throw new ApiError(503, "fee_unavailable", "Atlantic did not report a base fee.");
  if (purpose !== "enroll") validateGrant(grant, price);
  if (purpose === "warmup-fund") await checkWarmupFunding(chain, signer.address, grant, price);
  const transfer = purpose !== "enroll" ? { to: wallet, gas: transferGas, value: grant } : {
    to: chain.config.sponsor, gas: 250_000n, value: 0n,
    data: encodeFunctionData({ abi: sponsorAbi, functionName: "enrollDemo", args: [wallet] }),
  };
  const raw = await signer.signTransaction({
    ...transfer, chainId: ATLANTIC_CHAIN_ID, type: "eip1559", nonce,
    maxFeePerGas: price * 2n, maxPriorityFeePerGas: 0n,
  });
  const { network } = chain.config;
  const sender = signer.address;
  const signed = { network, wallet, purpose, sender, nonce, raw, hash: keccak256(raw) };
  const operations = db.collection<OperatorOperation>("operator_operations");
  const stored = await lease.write(db, async (session) => {
    const previous = await operations.findOne({ network, wallet, purpose }, { session });
    if (previous) return previous;
    if (await operations.findOne({ network, sender, nonce }, { session })) return null;
    await operations.insertOne({ ...signed }, { session });
    return signed;
  });
  if (!stored) throw new ApiError(409, "operator_busy", "Another activation is using the operator. The request will retry.");
  return stored;
}

async function checkWarmupFunding(chain: Runtime, operator: Address, grant: bigint, fee: bigint) {
  if (await chain.client.getBalance({ address: operator }) < grant + 2n * transferGas * fee) {
    throw new ApiError(503, "activation_funds", activationFundsMessage);
  }
}

async function hasUnreservedWarmupFunding(
  db: Database, chain: Runtime, operator: Address, blockNumber: bigint, fee: bigint, session?: ClientSession,
) {
  const [balance, nonce] = await Promise.all([
    chain.client.getBalance({ address: operator, blockNumber }),
    chain.client.getTransactionCount({ address: operator, blockNumber }),
  ]);
  const maxTransferFee = 2n * transferGas * fee;
  let remaining = balance - chain.config.grant - maxTransferFee;
  if (remaining < 0n) return false;

  // Transfers below the nonce at this block are already reflected in its balance.
  const outstanding = db.collection<Enrollment>("enrollment").aggregate<{ grant: string }>([
    { $match: { network: enrollmentNetwork(chain), completed: 0, funded: 1 } },
    { $lookup: {
      from: "operator_operations", localField: "wallet", foreignField: "wallet", as: "confirmedFunding",
      pipeline: [{ $match: { network: chain.config.network, purpose: "warmup-fund", sender: operator, nonce: { $lt: nonce } } }],
    } },
    { $match: { confirmedFunding: { $size: 0 } } },
    { $project: { _id: 0, grant: 1 } },
  ], { session });
  for await (const row of outstanding) {
    remaining -= BigInt(row.grant) + maxTransferFee;
    if (remaining < 0n) return false;
  }
  return true;
}

export async function warmupActivationIssue(db: Database, chain: Runtime, head: { number: bigint; baseFeePerGas: bigint | null }) {
  const { operator, grant } = chain.config;
  if (!operator) return "App-funded activation is unavailable. Already-active wallets can still register.";
  const price = head.baseFeePerGas;
  try {
    validateGrant(grant, price);
  } catch (error) {
    if (error instanceof ApiError) return error.message;
    throw error;
  }
  if (!await hasUnreservedWarmupFunding(db, chain, operator.address, head.number, price)) return activationFundsMessage;
}

async function reserveEnrollment(db: Database, row: Enrollment, ceiling?: bigint) {
  const { network, wallet, invite } = row;
  const enrollments = db.collection<Enrollment>("enrollment");
  await db.transaction(`enrollment:${network}`, async (session) => {
    if (await enrollments.findOne({ network, wallet }, { session })) return;
    // Completions during a policy read still count against its earlier budget observation.
    if (ceiling !== undefined) {
      const reserved = await enrollments.countDocuments({ network, completed: { $in: [0, 1] } }, { session });
      if (BigInt(reserved) >= ceiling) {
        throw new ApiError(409, "demo_capacity", "The demo sponsor has no available enrollment slots.");
      }
    }
    if (await enrollments.findOne({ network, invite }, { session })) {
      throw new ApiError(409, "invite_used", "This invite already belongs to another wallet.");
    }
    await enrollments.insertOne(row, { session });
  });
}

function enrollmentRow(chain: Runtime, wallet: Address, invite: string, active: boolean): Enrollment {
  return {
    network: enrollmentNetwork(chain), wallet, invite: hashText(invite),
    funded: Number(!active), grant: String(active ? 0n : chain.config.grant), sweep: null,
    sweep_hash: null, sweep_raw: null, sweep_excess: null, completed: Number(active && chain.config.faucetWarmup === true),
  };
}

async function enrollWarmup(db: Database, chain: Runtime, wallet: Address): Promise<ActivationState> {
  await checkChain(chain);
  const head = await chain.client.getBlock({ blockTag: "latest" });
  const [active, balance, code, registered, ready] = await Promise.all([
    exists(chain, wallet, tag(head.number)), chain.client.getBalance({ address: wallet, blockNumber: head.number }),
    chain.client.getCode({ address: wallet, blockNumber: head.number }),
    chain.client.readContract({ address: chain.config.onboarding, abi: onboardingAbi, functionName: "registered",
      args: [wallet], blockNumber: head.number }),
    faucetAvailable(chain, head),
  ]);
  if (code && code !== "0x") throw new ApiError(400, "unsupported_wallet", "Use a dedicated Atlantic signing wallet.");
  if (registered) throw new ApiError(409, "warmup_ineligible", "This wallet has already registered.");
  if (!ready) throw new ApiError(409, "sponsor_unavailable", "FaucetSponsor is temporarily unavailable.");
  if (active) return { phase: "complete" };
  if (balance !== 0n) throw new ApiError(409, "activation_in_progress", "Wait for Atlantic to confirm your wallet activation.");

  const operator = await operatorWallet(chain);
  // Keep the existing unique enrollment index and private invite records.
  const row = enrollmentRow(chain, wallet, `public-warmup:${wallet.toLowerCase()}`, false);
  const enrollments = db.collection<Enrollment>("enrollment");
  return db.transaction(`enrollment:${row.network}`, async (session) => {
    if (await enrollments.findOne({ network: row.network, wallet }, { session })) return { phase: "funding" };
    const fundingHead = await finalizedBlock(chain);
    const price = fundingHead.baseFeePerGas;
    validateGrant(chain.config.grant, price);
    if (!await hasUnreservedWarmupFunding(db, chain, operator.address, fundingHead.number, price, session)) {
      throw new ApiError(503, "activation_funds", activationFundsMessage);
    }
    await enrollments.insertOne(row, { session });
    return { phase: "funding" };
  });
}

export async function enroll(db: Database, chain: Runtime, wallet: Address, invite?: string): Promise<ActivationState> {
  const network = enrollmentNetwork(chain);
  if (await load(db, chain, wallet)) return { phase: "enrolling" };
  if (chain.config.faucetWarmup) return enrollWarmup(db, chain, wallet);
  if (!invite || !chain.config.invites.includes(invite)) throw new ApiError(403, "invalid_invite", "Enter a valid demo invite.");
  await operatorWallet(chain);
  const enrollments = db.collection<Enrollment>("enrollment");
  const completed = await enrollments.countDocuments({ network, completed: 1 });
  const head = await chain.client.getBlock({ blockTag: "latest" });
  const budgetAt = (functionName: "demoBudgetWei" | "demoAllocatedWei" | "demoWalletBudgetWei") =>
    chain.client.readContract({ address: chain.config.sponsor, abi: sponsorAbi, functionName, blockNumber: head.number });
  const [isActive, walletQuota, budget, allocated, perWallet, bytecode] = await Promise.all([
    exists(chain, wallet), quota(chain, wallet, head.number),
    budgetAt("demoBudgetWei"), budgetAt("demoAllocatedWei"), budgetAt("demoWalletBudgetWei"),
    chain.client.getCode({ address: wallet }),
  ]);
  if (bytecode && bytecode !== "0x") throw new ApiError(400, "unsupported_wallet", "Use a dedicated Atlantic signing wallet.");
  if (walletQuota[0] > 0) return { phase: "complete" };
  const grant = chain.config.grant;
  if (!isActive) validateGrant(grant, head.baseFeePerGas);
  if (!await sponsorAvailable(chain, head)) {
    throw new ApiError(409, "sponsor_unavailable", "WelcomeSponsor is unavailable. Your invite can be used when sponsorship resumes.");
  }
  const slots = perWallet > 0n && budget >= allocated ? (budget - allocated) / perWallet : 0n;
  const ceiling = slots + BigInt(completed);
  const phase = isActive ? "enrolling" : "funding";
  await reserveEnrollment(db, enrollmentRow(chain, wallet, invite, isActive), ceiling);
  return { phase };
}

export async function submitSweep(db: Database, chain: Runtime, wallet: Address, raw: Hex) {
  await checkChain(chain);
  const row = await load(db, chain, wallet);
  if (!row?.sweep || !row.funded) throw new ApiError(409, "no_sweep", "Wait for the activation grant to confirm.");
  const quoted = JSON.parse(row.sweep) as Sweep;
  const hash = await verifySweep(raw, wallet, quoted);
  if (row.sweep_hash) {
    if (row.sweep_hash === hash) return { hash };
    throw new ApiError(409, "sweep_in_progress", "The activation transfer is already in progress.");
  }
  const [latest, balance, nonce] = await Promise.all([
    chain.client.getBlock({ blockTag: "latest" }), chain.client.getBalance({ address: wallet }),
    chain.client.getTransactionCount({ address: wallet, blockTag: "pending" }),
  ]);
  const enrollments = db.collection<Enrollment>("enrollment");
  const unsubmitted = { network: row.network, wallet, sweep_hash: null, sweep: row.sweep };
  if (!latest.baseFeePerGas || latest.baseFeePerGas > BigInt(quoted.priceWei)) {
    const result = await enrollments.updateOne(unsubmitted, { $set: { sweep: null } });
    if (!result.matchedCount && (await load(db, chain, wallet))?.sweep_hash === hash) return { hash };
    throw new ApiError(409, "activation_fee_changed", "Atlantic fees changed. Review the updated transfer.");
  }
  const grant = BigInt(row.grant);
  if (balance < grant || nonce !== quoted.nonce) {
    if ((await load(db, chain, wallet))?.sweep_hash === hash) return { hash };
    throw new ApiError(409, "activation_balance_changed", "The activation balance or nonce has changed.");
  }
  const excess = balance - grant;
  const updated = await enrollments.updateOne(unsubmitted, {
    $set: { sweep_hash: hash, sweep_raw: raw, sweep_excess: String(excess) },
  });
  if (!updated.matchedCount && (await load(db, chain, wallet))?.sweep_hash !== hash) {
    throw new ApiError(409, "sweep_in_progress", "Review the latest activation state and try again.");
  }
  return { hash };
}

function quantity(value: Hex | undefined, name: string): bigint {
  if (typeof value !== "string" || !/^0x[\da-f]+$/i.test(value)) {
    throw new ApiError(400, "invalid_sweep", `The activation transfer is missing ${name}.`);
  }
  return BigInt(value);
}

async function verifySweepHash(chain: Runtime, wallet: Address, hash: Hex, sweep: Sweep) {
  let transaction = await rawTransaction(chain, hash);
  for (let attempt = 0; !transaction && attempt < 5; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    transaction = await rawTransaction(chain, hash);
  }
  if (!transaction) {
    throw new ApiError(409, "sweep_not_visible", "Atlantic has not reported the activation transfer yet. Try again.");
  }
  const price = BigInt(sweep.priceWei);
  let matches = false;
  try {
    matches = isHash(transaction.hash) && transaction.hash.toLowerCase() === hash.toLowerCase()
      && isAddressEqual(transaction.from, wallet) && transaction.type === "0x2"
      && !!transaction.to && isAddressEqual(transaction.to, sweep.to)
      && (transaction.input ?? "0x") === "0x"
      && Number(quantity(transaction.chainId, "chainId")) === ATLANTIC_CHAIN_ID
      && quantity(transaction.nonce, "nonce") === BigInt(sweep.nonce)
      && quantity(transaction.gas, "gas") === BigInt(sweep.gas)
      && quantity(transaction.maxFeePerGas, "maxFeePerGas") === price
      && quantity(transaction.maxPriorityFeePerGas, "maxPriorityFeePerGas") === price
      && quantity(transaction.value, "value") === BigInt(sweep.valueWei)
      && !transaction.accessList?.length;
  } catch {
    matches = false;
  }
  if (!matches) {
    throw new ApiError(400, "invalid_sweep", "The browser wallet sent a transfer that does not match the activation quote.");
  }
}

export async function submitSweepHash(db: Database, chain: Runtime, wallet: Address, hash: Hex) {
  await checkChain(chain);
  const row = await load(db, chain, wallet);
  if (!row?.sweep || !row.funded) throw new ApiError(409, "no_sweep", "Wait for the activation grant to confirm.");
  const quoted = JSON.parse(row.sweep) as Sweep;
  if (row.sweep_hash) {
    if (row.sweep_hash === hash) return { hash };
    throw new ApiError(409, "sweep_in_progress", "The activation transfer is already in progress.");
  }
  await verifySweepHash(chain, wallet, hash, quoted);
  const updated = await db.collection<Enrollment>("enrollment").updateOne(
    { network: row.network, wallet, sweep_hash: null, sweep: row.sweep },
    { $set: { sweep_hash: hash, sweep_raw: null, sweep_excess: null } },
  );
  if (!updated.matchedCount && (await load(db, chain, wallet))?.sweep_hash !== hash) {
    throw new ApiError(409, "sweep_in_progress", "Review the latest activation state and try again.");
  }
  return { hash };
}

async function requestSweep(db: Database, chain: Runtime, enrollment: Enrollment): Promise<ActivationState> {
  const wallet = enrollment.wallet;
  const funding = await operation(db, chain, wallet, fundingPurpose(chain));
  if (!funding) return { phase: "funding" };
  const block = await finalizedBlock(chain);
  const fundingResult = await receiptState(chain, funding.hash, block);
  const fundingHash = funding.hash;
  if (fundingResult === "failed") return { phase: "failed", fundingHash, message: "The operator funding transfer reverted." };
  if (fundingResult === "pending") return { phase: "funding", fundingHash };
  if (enrollment.sweep_hash) {
    const sweepHash = enrollment.sweep_hash;
    const result = await receiptState(chain, sweepHash, block);
    if (result === "failed") return { phase: "failed", fundingHash, sweepHash, message: "The activation transfer reverted." };
    if (result === "pending") return { phase: "confirming", fundingHash, sweepHash };
    const [balance, active] = await Promise.all([
      chain.client.getBalance({ address: wallet, blockNumber: block.number }),
      exists(chain, wallet, tag(block.number)),
    ]);
    const expected = enrollment.sweep_excess === null ? 0n : BigInt(enrollment.sweep_excess);
    if (active && balance === expected) return { phase: "enrolling", fundingHash, sweepHash };
    return { phase: "failed", fundingHash, sweepHash, message: "The activation transfer did not restore the wallet balance." };
  }
  if (enrollment.sweep) return { phase: "sweep", fundingHash, sweep: JSON.parse(enrollment.sweep) as Sweep };
  const signer = await operatorWallet(chain);
  const [active, balance, nonce, latest] = await Promise.all([
    exists(chain, wallet, tag(block.number)),
    chain.client.getBalance({ address: wallet, blockNumber: block.number }),
    chain.client.getTransactionCount({ address: wallet, blockNumber: block.number }),
    chain.client.getBlock({ blockTag: "latest" }),
  ]);
  if (!active || balance < BigInt(enrollment.grant)) {
    return { phase: "failed", fundingHash, message: "This wallet no longer holds the activation grant." };
  }
  const sweep = buildSweep(signer.address, BigInt(enrollment.grant), latest.baseFeePerGas ?? 0n, nonce);
  const updated = await db.collection<Enrollment>("enrollment").updateOne(
    { network: enrollment.network, wallet, sweep: null, completed: 0 },
    { $set: { sweep: JSON.stringify(sweep) } },
  );
  if (updated.matchedCount) return { phase: "sweep", fundingHash, sweep };
  const current = await load(db, chain, wallet);
  if (current?.sweep_hash) return { phase: "confirming", fundingHash, sweepHash: current.sweep_hash };
  if (current?.sweep) return { phase: "sweep", fundingHash, sweep: JSON.parse(current.sweep) as Sweep };
  return { phase: "funding", fundingHash };
}

export async function activationStatus(db: Database, chain: Runtime, wallet: Address): Promise<ActivationState | undefined> {
  const row = await load(db, chain, wallet);
  if (!row) return undefined;
  const [funding, enrollment] = await Promise.all([
    operation(db, chain, wallet, fundingPurpose(chain)),
    chain.config.faucetWarmup ? null : operation(db, chain, wallet, "enroll"),
  ]);
  const fundingHash = funding?.hash;
  const enrollmentHash = enrollment?.hash;
  const sweepHash = row.sweep_hash ?? undefined;
  if (row.completed === 1) return { phase: "complete", fundingHash, sweepHash, enrollmentHash };
  if (row.completed === 2) return { phase: "failed", fundingHash, sweepHash, enrollmentHash, message: "This activation could not complete. Contact the demo operator." };
  if (!row.funded) return { phase: "enrolling", enrollmentHash };
  return { ...(await requestSweep(db, chain, row)), enrollmentHash };
}

async function submitOperator(
  db: Database, chain: Runtime, lease: SyncLease, wallet: Address, purpose: Purpose, operation: OperatorOperation,
) {
  lease.signal.throwIfAborted();
  if (await submission(chain, operation.raw, operation.hash) !== "refused") return;
  // A prior ambiguous submission could already have reached the chain. Keep
  // the durable operation when the RPC can see it by its signed hash.
  if (await rawTransaction(chain, operation.hash) || await rawReceipt(chain, operation.hash)) return;
  const { network } = chain.config;
  await lease.write(db, async (session) => {
    const deleted = await db.collection<OperatorOperation>("operator_operations").deleteOne(
      { network, wallet, purpose, hash: operation.hash }, { session },
    );
    if (deleted.deletedCount) {
      await db.collection<Enrollment>("enrollment").updateOne(
        { network: enrollmentNetwork(chain), wallet, completed: 0 }, { $set: { completed: 2 } }, { session },
      );
    }
  });
}

async function progressEnrollment(db: Database, chain: Runtime, lease: SyncLease, row: Enrollment, head: FinalizedHead) {
  const block = head.number;
  const { wallet } = row;
  const scope = { network: row.network, wallet };
  const enrollments = db.collection<Enrollment>("enrollment");
  const finish = (completed: 1 | 2) => lease.write(db, (session) => enrollments.updateOne(
    { ...scope, completed: 0 }, { $set: { completed } }, { session },
  ));
  if (row.funded) {
    const purpose = fundingPurpose(chain);
    const previous = await operation(db, chain, wallet, purpose);
    if (!previous && purpose === "warmup-fund" && await exists(chain, wallet)) return finish(1);
    const funding = previous ?? await prepareOperation(db, chain, lease, wallet, purpose, BigInt(row.grant));
    const status = await receiptState(chain, funding.hash, head);
    if (status === "failed") return finish(2);
    if (status === "pending") {
      await submitOperator(db, chain, lease, wallet, purpose, funding);
      return;
    }
    const { sweep_raw: raw, sweep_hash: hash } = row;
    if (!hash) return;
    const swept = await receiptState(chain, hash, head);
    if (swept === "failed") return finish(2);
    if (swept === "pending") {
      if (!raw) return;
      lease.signal.throwIfAborted();
      const sent = await submission(chain, raw, hash);
      if (sent === "refused" && !await rawTransaction(chain, hash) && !await rawReceipt(chain, hash)) {
        await lease.write(db, (session) => enrollments.updateOne(
          { ...scope, sweep_hash: hash }, { $set: { sweep: null, sweep_hash: null, sweep_raw: null } }, { session },
        ));
      }
      return;
    }
    const [active, balance] = await Promise.all([
      exists(chain, wallet, tag(block)), chain.client.getBalance({ address: wallet, blockNumber: block }),
    ]);
    const expected = row.sweep_excess === null ? 0n : BigInt(row.sweep_excess);
    if (!active || balance !== expected) return finish(2);
  }
  if (chain.config.faucetWarmup) return finish(1);
  const [limit] = await quota(chain, wallet, block);
  if (limit > 0) return finish(1);
  const grant = await operation(db, chain, wallet, "enroll") ?? await prepareOperation(db, chain, lease, wallet, "enroll", 0n);
  const granted = await receiptState(chain, grant.hash, head);
  if (granted === "pending") await submitOperator(db, chain, lease, wallet, "enroll", grant);
  else await finish(granted === "success" ? 1 : 2);
}

export async function advanceEnrollments(db: Database, chain: Runtime, head: FinalizedHead, lease: SyncLease) {
  if (!chain.config.operator) return;
  const network = enrollmentNetwork(chain);
  const start = lease.positions.enrollment_after;
  const enrollments = db.collection<Enrollment>("enrollment");
  const page = (after: ObjectId | null) => enrollments.find({
    network, completed: 0, ...(after ? { _id: { $gt: after } } : {}),
  }).sort({ _id: 1 }).limit(8).toArray();
  const tail = await page(start);
  const rows = tail.length || !start ? tail : await page(null);
  let failed = false;
  for (const row of rows) {
    lease.signal.throwIfAborted();
    try {
      await progressEnrollment(db, chain, lease, row, head);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status >= 500) failed = true;
    }
    await lease.advance("enrollment_after", row._id);
  }
  if (failed) throw new Error("An enrollment could not be reconciled");
}
