import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  createPublicClient, createWalletClient, http, isAddress, isHash, isHex, keccak256, numberToHex,
  type Address, type Hex, type Hash, type RpcTransaction, type RpcTransactionReceipt,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { z } from "zod";
import { atlantic, ATLANTIC_CHAIN_ID, ATLANTIC_RPC, SPONSOR_REGISTRY } from "../src/lib/network";

const defaultDeployment = "deployments/atlantic.json";

export function requireThat(condition: unknown, detail: string): asserts condition {
  if (!condition) throw new Error(detail);
}

export function required(name: string) {
  const value = process.env[name]?.trim();
  requireThat(value, `Set ${name} to run this command`);
  return value;
}

export function signer(name: string): PrivateKeyAccount {
  const value = required(name);
  requireThat(/^0x[0-9a-fA-F]{64}$/.test(value), `${name} needs a dedicated 32-byte testnet key`);
  try {
    return privateKeyToAccount(value as Hex);
  } catch {
    throw new Error(`${name} needs a valid testnet signing key`);
  }
}

export function sameAddress(a: string | null | undefined, b: string | null | undefined) {
  return a != null && b != null && a.toLowerCase() === b.toLowerCase();
}

export async function connectAtlantic({
  batch = false, timeout = 15_000, retryCount = 0,
}: { batch?: boolean; timeout?: number; retryCount?: number } = {}) {
  const url = URL.parse(process.env.ATLANTIC_RPC_URL?.trim() || ATLANTIC_RPC);
  requireThat(url?.protocol === "https:", "Use an HTTPS Atlantic Testnet endpoint in ATLANTIC_RPC_URL");
  const transport = http(url.href, { retryCount, timeout, batch });
  const publicClient = createPublicClient({ chain: atlantic, transport, pollingInterval: 2_000 });
  requireThat(await publicClient.getChainId() === ATLANTIC_CHAIN_ID, "RPC must report Atlantic chain ID 688689");
  return {
    publicClient,
    wallet: (account: PrivateKeyAccount) => createWalletClient({ chain: atlantic, account, transport }),
  };
}

export type AtlanticConnection = Awaited<ReturnType<typeof connectAtlantic>>;

const address = z.custom<Address>((value) => typeof value === "string" && isAddress(value));
const hash = z.custom<Hash>((value) => typeof value === "string" && isHash(value))
  .transform((value) => value.toLowerCase() as Hash);

function unsignedDecimal(bits: number, minimum = 0n) {
  const limit = 1n << BigInt(bits);
  return z.string().refine((value) => value.length <= 78 && /^(0|[1-9]\d*)$/.test(value)
    && BigInt(value) >= minimum && BigInt(value) < limit);
}

const deploymentSchema = z.object({
  chainId: z.literal(ATLANTIC_CHAIN_ID),
  registry: address.refine((value) => sameAddress(value, SPONSOR_REGISTRY)),
  owner: address,
  issuer: address,
  enroller: address,
  nativeCaller: address,
  sponsorshipFeeCapWei: unsignedDecimal(64, 1n),
  sponsor: address.optional(),
  onboarding: address.optional(),
  fixture: address.optional(),
  playground: address.optional(),
  deployedAt: unsignedDecimal(64, 1n).optional(),
  constructorArguments: z.tuple([
    address, address, address, address, address,
    unsignedDecimal(256), unsignedDecimal(256), z.number().int().min(1).max(0xffffffff), unsignedDecimal(256),
  ]),
  transactions: z.record(z.string(), hash),
  failedTransactions: z.record(z.string(), z.array(hash)).optional(),
}).refine(({ owner, issuer, enroller, registry, nativeCaller, constructorArguments }) =>
  [owner, issuer, enroller, registry, nativeCaller].every((value, index) => sameAddress(value, constructorArguments[index] as Address)));

export type Deployment = z.infer<typeof deploymentSchema>;

export type CompletedDeployment = Deployment & {
  sponsor: Address;
  onboarding: Address;
  fixture: Address;
  deployedAt: string;
};

export function deploymentPath() {
  return process.env.ATLANTIC_DEPLOYMENT_JSON?.trim() || defaultDeployment;
}

export function evidencePath(kind: string) {
  return join(process.env.ATLANTIC_EVIDENCE_DIR?.trim() || "evidence", `atlantic-${kind}.json`);
}

export function artifactPath(name: string) {
  return join(process.env.ATLANTIC_ARTIFACTS_DIR?.trim() || "out", `${name}.sol`, `${name}.json`);
}

export function writeAtomicFile(path: string, content: string, mode?: number) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}${path.endsWith(".lock") ? ".lock" : ".tmp"}`;
  try {
    writeFileSync(temp, content, { flag: "wx", flush: true, mode });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function writeJson(path: string, value: unknown) {
  const content = JSON.stringify(value, (_, item: unknown) => typeof item === "bigint" ? item.toString() : item, 2);
  writeAtomicFile(path, `${content}\n`);
}

export function loadDeployment(): Deployment | undefined {
  const path = deploymentPath();
  if (!existsSync(path)) return undefined;
  const content = readFileSync(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error("Invalid Atlantic deployment manifest");
  }
  const result = deploymentSchema.safeParse(parsed);
  requireThat(result.success, "Invalid Atlantic deployment manifest");
  return result.data;
}

export function completedDeployment(): CompletedDeployment {
  const deployment = loadDeployment();
  requireThat(deployment?.sponsor && deployment.onboarding && deployment.fixture && deployment.deployedAt
    && deployment.transactions.vaultLock,
    "Complete npm run deploy:atlantic before running verification");
  return { ...deployment, sponsor: deployment.sponsor, onboarding: deployment.onboarding,
    fixture: deployment.fixture, deployedAt: deployment.deployedAt };
}

export function sanitizedError(error: unknown): string {
  const short = error instanceof Error && "shortMessage" in error && typeof error.shortMessage === "string"
    ? error.shortMessage : error instanceof Error ? error.message : "Unexpected failure";
  return short.split("\n")[0]
    .replace(/https?:\/\/[^\s"']+/gi, "[RPC endpoint]")
    .replace(/0x[a-f\d]{96,}/gi, "[transaction data]")
    .slice(0, 300);
}

export async function run(fn: () => Promise<void>) {
  try {
    await fn();
  } catch (error) {
    console.error(sanitizedError(error));
    process.exitCode = 1;
  }
}

export async function receiptFor(client: AtlanticConnection["publicClient"], hash: Hash) {
  const canonicalHash = hash.toLowerCase() as Hash;
  const included = await client.waitForTransactionReceipt({
    hash: canonicalHash, confirmations: 1, timeout: 90_000, checkReplacement: false,
  });
  // Require an actual finalized Atlantic block and ensure the canonical receipt has not moved.
  for (let wait = 0; wait < 30; wait++) {
    const finalized = await client.getBlock({ blockTag: "finalized" });
    if (finalized.number >= included.blockNumber) {
      const receipt = await client.request({ method: "eth_getTransactionReceipt", params: [canonicalHash] });
      requireThat(receipt?.blockHash.toLowerCase() === included.blockHash.toLowerCase()
        && receipt.transactionHash.toLowerCase() === canonicalHash && BigInt(receipt.blockNumber) === included.blockNumber,
        "Receipt changed while waiting for finality");
      return receipt as RpcTransactionReceipt & { payer?: Address };
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error(`Finality timed out for ${hash}`);
}

export async function rawTransaction(client: AtlanticConnection["publicClient"], hash: Hash) {
  const transaction = await client.request({ method: "eth_getTransactionByHash", params: [hash.toLowerCase() as Hash] });
  requireThat(transaction && "blockNumber" in transaction && transaction.blockNumber,
    "Expected an included transaction");
  return transaction as Omit<RpcTransaction, "type"> & { type: Hex; payer?: Address };
}

export async function accountExists(client: AtlanticConnection["publicClient"], address: Address, block: Hex | "latest" = "latest") {
  const proof = await client.request({ method: "eth_getProof", params: [address, [], block] });
  const state = proof as typeof proof & { isExist?: boolean };
  requireThat(typeof state?.isExist === "boolean", "RPC must expose the Pharos eth_getProof isExist field");
  return state.isExist;
}

export async function submitRaw(client: AtlanticConnection["publicClient"], raw: Hex, onSubmitting?: (hash: Hash) => void) {
  requireThat(isHex(raw, { strict: true }), "Invalid raw transaction");
  const expected = keccak256(raw);
  onSubmitting?.(expected);
  const hash = await client.request({ method: "eth_sendRawTransaction", params: [raw] });
  requireThat(isHash(hash) && hash.toLowerCase() === expected, "RPC returned a hash that differs from the signed transaction");
  return expected;
}

export type TransactionIntent = { to?: Address; data?: Hex; value?: bigint };

export async function signOrdinaryTransaction(
  client: AtlanticConnection["publicClient"], account: PrivateKeyAccount, payment: TransactionIntent,
  { gas: suppliedGas, maxFeePerGas: suppliedFee, maxPriorityFeePerGas = 0n }: {
    gas?: bigint;
    maxFeePerGas?: bigint;
    maxPriorityFeePerGas?: bigint;
  } = {},
) {
  const intent = { ...payment };
  const address = account.address;
  const maxFeePerGas = suppliedFee ?? ((await client.getBlock({ blockTag: "latest" })).baseFeePerGas ?? 0n) * 2n;
  requireThat(maxFeePerGas > 0n && maxPriorityFeePerGas >= 0n && maxPriorityFeePerGas <= maxFeePerGas,
    "Atlantic transaction fee is unavailable");
  const fees = { maxFeePerGas, maxPriorityFeePerGas };
  const [nonce, balance, gas] = await Promise.all([
    client.getTransactionCount({ address, blockTag: "pending" }),
    client.getBalance({ address, blockTag: "pending" }),
    suppliedGas ?? client.estimateGas({ ...intent, ...fees, account: address }).then((estimate) => estimate + estimate / 5n),
  ]);
  requireThat(gas > 0n && balance >= (intent.value ?? 0n) + gas * maxFeePerGas,
    "The signer cannot cover the transaction value and gas cap");
  return account.signTransaction({ ...intent, ...fees, gas, nonce, chainId: ATLANTIC_CHAIN_ID, type: "eip1559" });
}

export function quantity(value: bigint) {
  return numberToHex(value);
}
