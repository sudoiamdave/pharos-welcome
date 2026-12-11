import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  createPublicClient, createWalletClient, http, isAddress, isHash, isHex, keccak256, numberToHex,
  type Address, type Hex, type Hash, type RpcTransaction, type RpcTransactionReceipt,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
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
  return privateKeyToAccount(value as Hex);
}

export function sameAddress(a: string | null | undefined, b: string | null | undefined) {
  return a != null && b != null && a.toLowerCase() === b.toLowerCase();
}

export async function connectAtlantic({
  batch = false, timeout = 15_000, retryCount = 0,
}: { batch?: boolean; timeout?: number; retryCount?: number } = {}) {
  const url = process.env.ATLANTIC_RPC_URL?.trim() || ATLANTIC_RPC;
  requireThat(url.startsWith("https://"), "Use an HTTPS Atlantic Testnet endpoint in ATLANTIC_RPC_URL");
  const transport = http(url, { retryCount, timeout, batch });
  const publicClient = createPublicClient({ chain: atlantic, transport, pollingInterval: 2_000 });
  requireThat(await publicClient.getChainId() === ATLANTIC_CHAIN_ID, "RPC must report Atlantic chain ID 688689");
  return {
    publicClient,
    wallet: (account: PrivateKeyAccount) => createWalletClient({ chain: atlantic, account, transport }),
  };
}

export type AtlanticConnection = Awaited<ReturnType<typeof connectAtlantic>>;

export type Deployment = {
  chainId: typeof ATLANTIC_CHAIN_ID;
  registry: Address;
  owner: Address;
  issuer: Address;
  enroller: Address;
  nativeCaller: Address;
  sponsorshipFeeCapWei: string;
  sponsor?: Address;
  onboarding?: Address;
  fixture?: Address;
  playground?: Address;
  deployedAt?: string;
  constructorArguments: [Address, Address, Address, Address, Address, string, string, number, string];
  transactions: Record<string, Hash>;
};

export type CompletedDeployment = Deployment & {
  sponsor: Address;
  onboarding: Address;
  fixture: Address;
  deployedAt: string;
};

export function deploymentPath() {
  return process.env.ATLANTIC_DEPLOYMENT_JSON?.trim() || defaultDeployment;
}

export function writeJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const content = JSON.stringify(value, (_, item: unknown) => typeof item === "bigint" ? item.toString() : item, 2);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${content}\n`, { flag: "wx" });
  renameSync(temp, path);
}

export function loadDeployment(): Deployment | undefined {
  const path = deploymentPath();
  if (!existsSync(path)) return undefined;
  const src = JSON.parse(readFileSync(path, "utf8")) as Partial<Deployment>;
  requireThat(src && src.chainId === ATLANTIC_CHAIN_ID && sameAddress(src.registry, SPONSOR_REGISTRY)
    && src.owner && isAddress(src.owner) && src.issuer && isAddress(src.issuer)
    && src.enroller && isAddress(src.enroller) && src.nativeCaller && isAddress(src.nativeCaller)
    && src.sponsorshipFeeCapWei && /^[1-9]\d{0,19}$/.test(src.sponsorshipFeeCapWei)
    && src.constructorArguments?.length === 9 && src.transactions && !Array.isArray(src.transactions)
    && Object.values(src.transactions).every((item) => typeof item === "string" && isHash(item)),
    "Invalid Atlantic deployment manifest");
  for (const address of [src.sponsor, src.onboarding, src.fixture, src.playground]) {
    requireThat(address == null || isAddress(address), "Invalid deployed address in Atlantic manifest");
  }
  return src as Deployment;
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
  const included = await client.waitForTransactionReceipt({
    hash, confirmations: 1, timeout: 90_000, checkReplacement: false,
  });
  // Require an actual finalized Atlantic block and ensure the canonical receipt has not moved.
  for (let wait = 0; wait < 30; wait++) {
    const finalized = await client.getBlock({ blockTag: "finalized" });
    if (finalized.number >= included.blockNumber) {
      const receipt = await client.request({ method: "eth_getTransactionReceipt", params: [hash] });
      requireThat(receipt?.blockHash === included.blockHash && receipt.transactionHash === hash,
        "Receipt changed while waiting for finality");
      return receipt as RpcTransactionReceipt & { payer?: Address };
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error(`Finality timed out for ${hash}`);
}

export async function rawTransaction(client: AtlanticConnection["publicClient"], hash: Hash) {
  const transaction = await client.request({ method: "eth_getTransactionByHash", params: [hash] });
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
  return hash;
}

export function quantity(value: bigint) {
  return numberToHex(value);
}
