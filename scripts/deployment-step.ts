import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { isHex, keccak256, parseTransaction, recoverTransactionAddress, type Address, type Hash, type Hex } from "viem";
import { ATLANTIC_CHAIN_ID } from "../src/lib/network";
import {
  rawTransaction, receiptFor, requireThat, sameAddress, submitRaw, writeAtomicFile,
  type AtlanticConnection, type TransactionIntent,
} from "./atlantic";

type Receipt = Awaited<ReturnType<typeof receiptFor>>;

export function pendingDeploymentPath(path: string, name: string) {
  return `${path}.${name === "playgroundDeploy" ? "playground" : name}-tx.lock`;
}

async function receiptOrNull(client: AtlanticConnection["publicClient"], hash: Hash) {
  try {
    return await client.request({ method: "eth_getTransactionReceipt", params: [hash] });
  } catch {
    return null;
  }
}

async function transactionOrNull(client: AtlanticConnection["publicClient"], hash: Hash) {
  try {
    return await client.request({ method: "eth_getTransactionByHash", params: [hash] });
  } catch {
    return null;
  }
}

function alreadyIncluded(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /already (?:known|recorded|exists)|known transaction/i.test(message);
}

function matchesIntent(intent: TransactionIntent, to: Address | null | undefined, data: Hex | undefined, value: bigint) {
  return (intent.to ? sameAddress(intent.to, to) : to == null)
    && (intent.data ?? "0x").toLowerCase() === (data ?? "0x").toLowerCase()
    && (intent.value ?? 0n) === value;
}

async function checkSignedIntent(raw: string, owner: Address, intent: TransactionIntent, name: string) {
  requireThat(isHex(raw, { strict: true }) && raw.startsWith("0x02"), `Invalid signed transaction for ${name}`);
  const serializedTransaction = raw as `0x02${string}`;
  const parsed = parseTransaction(serializedTransaction);
  const sender = await recoverTransactionAddress({ serializedTransaction });
  requireThat(parsed.chainId === ATLANTIC_CHAIN_ID && sameAddress(sender, owner)
    && matchesIntent(intent, parsed.to, parsed.data, parsed.value ?? 0n),
    `Signed transaction for ${name} does not match the deployment settings`);
  return serializedTransaction;
}

export async function completeDeploymentStep({ client, path, name, owner, intent, saved, restart, sign, record }: {
  client: AtlanticConnection["publicClient"];
  path: string;
  name: string;
  owner: Address;
  intent: TransactionIntent;
  saved?: Hash;
  restart?: boolean;
  sign: () => Promise<Hex>;
  record: (hash: Hash, receipt: Receipt) => void | Promise<void>;
}) {
  const pendingPath = pendingDeploymentPath(path, name);
  if (restart && existsSync(pendingPath)) unlinkSync(pendingPath);
  const savedRaw = !restart && existsSync(pendingPath) ? readFileSync(pendingPath, "utf8").trim() : undefined;
  let hash = restart ? undefined : saved?.toLowerCase() as Hash | undefined;
  if (!hash || savedRaw !== undefined) {
    const raw = await checkSignedIntent(savedRaw ?? await sign(), owner, intent, name);
    const expected = keccak256(raw);
    requireThat(!hash || hash === expected, `Signed transaction for ${name} does not match the saved hash`);
    if (!hash) {
      if (savedRaw === undefined) writeAtomicFile(pendingPath, `${raw}\n`, 0o600);
      console.log(`${name} signed transaction ${expected}`);
      const existing = await receiptOrNull(client, expected) ?? await transactionOrNull(client, expected);
      if (!existing) {
        try {
          await submitRaw(client, raw);
        } catch (error) {
          if (!alreadyIncluded(error)) throw error;
          const recovered = await receiptOrNull(client, expected) ?? await transactionOrNull(client, expected);
          if (!recovered) throw error;
        }
      }
      hash = expected;
    }
  }

  const receipt = await receiptFor(client, hash);
  const [transaction, block] = await Promise.all([
    rawTransaction(client, hash), client.getBlock({ blockNumber: BigInt(receipt.blockNumber) }),
  ]);
  requireThat((receipt.status === "0x1" || receipt.status === "0x0") && sameAddress(receipt.from, owner)
    && sameAddress(transaction.from, owner) && transaction.hash.toLowerCase() === hash
    && block.hash === receipt.blockHash && transaction.blockHash === receipt.blockHash
    && matchesIntent(intent, transaction.to, transaction.input, BigInt(transaction.value)),
    `Finalized transaction for ${name} does not match the deployment settings`);
  await record(hash, receipt);
  if (existsSync(pendingPath)) unlinkSync(pendingPath);
  requireThat(receipt.status === "0x1", `Deployment step ${name} reverted at ${hash}. Resolve the error and rerun the command to retry.`);
  console.log(`${name} finalized ${hash}`);
  return receipt;
}
