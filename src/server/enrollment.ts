import type { DatabaseSync } from "node:sqlite";
import { encodeFunctionData, isAddressEqual, keccak256, type Address, type Hex } from "viem";
import { sponsorAbi } from "../lib/contracts";
import type { ActivationState } from "../lib/model";
import { ATLANTIC_CHAIN_ID } from "../lib/network";
import { buildSweep, verifySweep } from "./activation-quote";
import { checkChain, exists, finalizedBlock, quota, rawReceipt, rawTransaction, submission, tag, type Runtime } from "./chain";
import { inTransaction } from "./db";
import { ApiError } from "./http";
import { hashText } from "./session";

type Sweep = NonNullable<ActivationState["sweep"]>;
type Purpose = "fund" | "enroll";
type Enrollment = {
  wallet: Address; funded: number; grant: string; sweep: string | null;
  sweep_hash: Hex | null; sweep_raw: Hex | null; completed: number;
};
type OperatorOperation = { raw: Hex; hash: Hex };
const enrollmentOffsets = new Map<string, number>();
const transferGas = 21_000n;

function validateGrant(grant: bigint, price: bigint | null) {
  if (!price || price <= 0n) throw new ApiError(503, "fee_unavailable", "Atlantic did not report a base fee.");
  if (grant <= transferGas * price || grant > 10_000_000_000_000_000n) {
    throw new ApiError(503, "invalid_grant", "The activation grant must cover the return transfer and fit within 0.01 PHRS.");
  }
}

function load(db: DatabaseSync, chain: Runtime, wallet: Address): Enrollment | undefined {
  return db.prepare("SELECT * FROM enrollment WHERE network=? AND wallet=?").get(chain.config.network, wallet) as Enrollment | undefined;
}

function operation(db: DatabaseSync, chain: Runtime, wallet: Address, purpose: Purpose): OperatorOperation | undefined {
  return db.prepare("SELECT raw, hash FROM operator_operations WHERE network=? AND wallet=? AND purpose=?")
    .get(chain.config.network, wallet, purpose) as OperatorOperation | undefined;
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

async function receiptState(chain: Runtime, hash: Hex, block: bigint): Promise<"pending" | "success" | "failed"> {
  const receipt = await rawReceipt(chain, hash);
  if (!receipt || BigInt(receipt.blockNumber) > block) return "pending";
  return receipt.status === "0x1" ? "success" : "failed";
}

async function prepareOperation(db: DatabaseSync, chain: Runtime, wallet: Address, purpose: Purpose, grant: bigint) {
  const existing = operation(db, chain, wallet, purpose);
  if (existing) return existing;
  const signer = await operatorWallet(chain);
  const [nonce, block] = await Promise.all([
    chain.client.getTransactionCount({ address: signer.address, blockTag: "pending" }),
    chain.client.getBlock({ blockTag: "latest" }),
  ]);
  const price = block.baseFeePerGas;
  if (!price || price <= 0n) throw new ApiError(503, "fee_unavailable", "Atlantic did not report a base fee.");
  if (purpose === "fund") validateGrant(grant, price);
  const transfer = purpose === "fund" ? { to: wallet, gas: transferGas, value: grant } : {
    to: chain.config.sponsor, gas: 250_000n, value: 0n,
    data: encodeFunctionData({ abi: sponsorAbi, functionName: "enrollDemo", args: [wallet] }),
  };
  const raw = await signer.signTransaction({
    ...transfer, chainId: ATLANTIC_CHAIN_ID, type: "eip1559", nonce,
    maxFeePerGas: price * 2n, maxPriorityFeePerGas: 0n,
  });
  const hash = keccak256(raw);
  const insert = db.prepare("INSERT OR IGNORE INTO operator_operations VALUES (?, ?, ?, ?, ?, ?, ?)");
  insert.run(chain.config.network, wallet, purpose, signer.address, nonce, raw, hash);
  const stored = operation(db, chain, wallet, purpose);
  if (!stored) throw new ApiError(409, "operator_busy", "Another activation is using the operator. The request will retry.");
  return stored;
}

export async function enroll(db: DatabaseSync, chain: Runtime, wallet: Address, invite: string): Promise<ActivationState> {
  const network = chain.config.network;
  if (load(db, chain, wallet)) return { phase: "enrolling" };
  if (!chain.config.invites.includes(invite)) throw new ApiError(403, "invalid_invite", "Enter a valid demo invite.");
  await operatorWallet(chain);
  const [isActive, walletQuota, budget, allocated, perWallet, bytecode] = await Promise.all([
    exists(chain, wallet), quota(chain, wallet),
    chain.client.readContract({ address: chain.config.sponsor, abi: sponsorAbi, functionName: "demoBudgetWei" }),
    chain.client.readContract({ address: chain.config.sponsor, abi: sponsorAbi, functionName: "demoAllocatedWei" }),
    chain.client.readContract({ address: chain.config.sponsor, abi: sponsorAbi, functionName: "demoWalletBudgetWei" }),
    chain.client.getCode({ address: wallet }),
  ]);
  if (bytecode && bytecode !== "0x") throw new ApiError(400, "unsupported_wallet", "Use a dedicated Atlantic signing wallet.");
  if (walletQuota[0] > 0) return { phase: "complete" };
  const grant = chain.config.grant;
  if (!isActive) validateGrant(grant, (await chain.client.getBlock({ blockTag: "latest" })).baseFeePerGas);
  const slots = perWallet > 0n && budget >= allocated ? (budget - allocated) / perWallet : 0n;
  inTransaction(db, () => {
    if (load(db, chain, wallet)) return;
    const outstanding = db.prepare("SELECT COUNT(*) AS count FROM enrollment WHERE network=? AND completed=0").get(network);
    if (BigInt(Number(outstanding?.count ?? 0)) >= slots) {
      throw new ApiError(409, "demo_capacity", "The demo sponsor has no available enrollment slots.");
    }
    const result = db.prepare("INSERT OR IGNORE INTO enrollment(network,wallet,invite,funded,grant) VALUES (?, ?, ?, ?, ?)")
      .run(network, wallet, hashText(invite), Number(!isActive), String(isActive ? 0n : grant));
    if (!result.changes) throw new ApiError(409, "invite_used", "This invite already belongs to another wallet.");
  });
  return { phase: isActive ? "enrolling" : "funding" };
}

export async function submitSweep(db: DatabaseSync, chain: Runtime, wallet: Address, raw: Hex) {
  await checkChain(chain);
  const row = load(db, chain, wallet);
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
  if (!latest.baseFeePerGas || latest.baseFeePerGas > BigInt(quoted.priceWei)) {
    db.prepare("UPDATE enrollment SET sweep=NULL WHERE network=? AND wallet=? AND sweep_hash IS NULL AND sweep=?")
      .run(chain.config.network, wallet, row.sweep);
    throw new ApiError(409, "activation_fee_changed", "Atlantic fees changed. Review the updated transfer.");
  }
  if (balance !== BigInt(row.grant) || nonce !== quoted.nonce) {
    throw new ApiError(409, "activation_balance_changed", "The activation balance or nonce has changed.");
  }
  const updated = db.prepare(`UPDATE enrollment SET sweep_hash=?, sweep_raw=?
    WHERE network=? AND wallet=? AND sweep_hash IS NULL AND sweep=?`).run(hash, raw, chain.config.network, wallet, row.sweep);
  if (!updated.changes && load(db, chain, wallet)?.sweep_hash !== hash) {
    throw new ApiError(409, "sweep_in_progress", "Review the latest activation state and try again.");
  }
  return { hash };
}

async function requestSweep(db: DatabaseSync, chain: Runtime, enrollment: Enrollment): Promise<ActivationState> {
  const wallet = enrollment.wallet;
  const funding = operation(db, chain, wallet, "fund");
  if (!funding) return { phase: "funding" };
  const block = await finalizedBlock(chain);
  const fundingResult = await receiptState(chain, funding.hash, block.number);
  const fundingHash = funding.hash;
  if (fundingResult === "failed") return { phase: "failed", fundingHash, message: "The operator funding transfer reverted." };
  if (fundingResult === "pending") return { phase: "funding", fundingHash };
  if (enrollment.sweep_hash) {
    const sweepHash = enrollment.sweep_hash;
    const result = await receiptState(chain, sweepHash, block.number);
    if (result === "failed") return { phase: "failed", fundingHash, sweepHash, message: "The activation transfer reverted." };
    if (result === "pending") return { phase: "confirming", fundingHash, sweepHash };
    const [balance, active] = await Promise.all([
      chain.client.getBalance({ address: wallet, blockNumber: block.number }),
      exists(chain, wallet, tag(block.number)),
    ]);
    if (active && balance === 0n) return { phase: "enrolling", fundingHash, sweepHash };
    return { phase: "failed", fundingHash, sweepHash, message: "The activated wallet must finish with 0 PHRS." };
  }
  if (enrollment.sweep) return { phase: "sweep", fundingHash, sweep: JSON.parse(enrollment.sweep) as Sweep };
  const signer = await operatorWallet(chain);
  const [active, balance, nonce, latest] = await Promise.all([
    exists(chain, wallet, tag(block.number)),
    chain.client.getBalance({ address: wallet, blockNumber: block.number }),
    chain.client.getTransactionCount({ address: wallet, blockNumber: block.number }),
    chain.client.getBlock({ blockTag: "latest" }),
  ]);
  if (!active || balance !== BigInt(enrollment.grant) || nonce !== 0) {
    return { phase: "failed", fundingHash, message: "This wallet no longer matches the fresh-wallet activation grant." };
  }
  const sweep = buildSweep(signer.address, balance, latest.baseFeePerGas ?? 0n, nonce);
  db.prepare("UPDATE enrollment SET sweep=? WHERE network=? AND wallet=? AND sweep IS NULL")
    .run(JSON.stringify(sweep), chain.config.network, wallet);
  return { phase: "sweep", fundingHash, sweep };
}

export async function activationStatus(db: DatabaseSync, chain: Runtime, wallet: Address): Promise<ActivationState | undefined> {
  const row = load(db, chain, wallet);
  if (!row) return undefined;
  const fundingHash = operation(db, chain, wallet, "fund")?.hash;
  const enrollmentHash = operation(db, chain, wallet, "enroll")?.hash;
  const sweepHash = row.sweep_hash ?? undefined;
  if (row.completed === 1) return { phase: "complete", fundingHash, sweepHash, enrollmentHash };
  if (row.completed === 2) return { phase: "failed", fundingHash, sweepHash, enrollmentHash, message: "This activation could not complete. Contact the demo operator." };
  if (!row.funded) return { phase: "enrolling", enrollmentHash };
  return { ...(await requestSweep(db, chain, row)), enrollmentHash };
}

async function submitOperator(
  db: DatabaseSync, chain: Runtime, wallet: Address, purpose: Purpose, operation: OperatorOperation,
) {
  if (await submission(chain, operation.raw, operation.hash) !== "refused") return;
  // A prior ambiguous submission could already have reached the chain. Keep
  // the durable operation when the RPC can see it by its signed hash.
  if (await rawTransaction(chain, operation.hash) || await rawReceipt(chain, operation.hash)) return;
  inTransaction(db, () => {
    const { network } = chain.config;
    const removed = db.prepare("DELETE FROM operator_operations WHERE network=? AND wallet=? AND purpose=? AND hash=?")
      .run(network, wallet, purpose, operation.hash);
    if (removed.changes) {
      db.prepare("UPDATE enrollment SET completed=2 WHERE network=? AND wallet=? AND completed=0").run(network, wallet);
    }
  });
}

async function progressEnrollment(db: DatabaseSync, chain: Runtime, row: Enrollment, block: bigint) {
  const { wallet } = row;
  const finish = (completed: number) => db.prepare("UPDATE enrollment SET completed=? WHERE network=? AND wallet=?")
    .run(completed, chain.config.network, wallet);
  if (row.funded) {
    const funding = await prepareOperation(db, chain, wallet, "fund", BigInt(row.grant));
    const status = await receiptState(chain, funding.hash, block);
    if (status === "failed") { finish(2); return; }
    if (status === "pending") {
      await submitOperator(db, chain, wallet, "fund", funding);
      return;
    }
    if (!row.sweep_raw || !row.sweep_hash) return;
    const swept = await receiptState(chain, row.sweep_hash, block);
    if (swept === "failed") { finish(2); return; }
    if (swept === "pending") {
      const sent = await submission(chain, row.sweep_raw, row.sweep_hash);
      if (sent === "refused") {
        db.prepare(`UPDATE enrollment SET sweep=NULL, sweep_hash=NULL, sweep_raw=NULL
          WHERE network=? AND wallet=? AND sweep_hash=?`).run(chain.config.network, wallet, row.sweep_hash);
      }
      return;
    }
    const [active, balance] = await Promise.all([
      exists(chain, wallet, tag(block)), chain.client.getBalance({ address: wallet, blockNumber: block }),
    ]);
    if (!active || balance !== 0n) { finish(2); return; }
  }
  const [limit] = await quota(chain, wallet, block);
  if (limit > 0) { finish(1); return; }
  const grant = await prepareOperation(db, chain, wallet, "enroll", 0n);
  const granted = await receiptState(chain, grant.hash, block);
  if (granted === "pending") await submitOperator(db, chain, wallet, "enroll", grant);
  else finish(granted === "success" ? 1 : 2);
}

export async function advanceEnrollments(db: DatabaseSync, chain: Runtime, block: bigint) {
  if (!chain.config.operator) return;
  // Funding and enrollment transactions use one operator account. Serialize the
  // signer path and keep each signed transaction durable before submitting it.
  const { network, dbPath } = chain.config;
  const key = `${dbPath}:${network}`;
  const start = enrollmentOffsets.get(key) ?? 0;
  const rows = db.prepare(`SELECT rowid AS offset, * FROM enrollment WHERE network=? AND completed=0 AND rowid>?
    ORDER BY rowid LIMIT 8`).all(network, start) as (Enrollment & { offset: number })[];
  enrollmentOffsets.set(key, rows.length === 8 ? rows[rows.length - 1].offset : 0);
  for (const row of rows) {
    try {
      await progressEnrollment(db, chain, row, block);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      // An unavailable operator or reserved nonce can recover on a later poll.
      if (error.status >= 500) return;
    }
  }
}
