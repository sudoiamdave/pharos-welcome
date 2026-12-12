import { createPublicClient, http, isHex, numberToHex, type Address, type Hex } from "viem";
import { registryAbi, sponsorAbi } from "../lib/contracts";
import { atlantic, ATLANTIC_CHAIN_ID } from "../lib/network";
import type { Deployment } from "./config";
import { ApiError } from "./http";

export type Rpc = ReturnType<typeof remote>;
export type Runtime = ReturnType<typeof runtime>;

class RpcFailure extends Error {
  constructor(readonly rpcCode: number, readonly rpcMessage: string) {
    super("Atlantic RPC request failed");
  }
}

function remote(url: string, deadline?: AbortSignal) {
  return async function request<T>(method: string, params: unknown[] = []): Promise<T> {
    const timeout = AbortSignal.timeout(12_000);
    const response = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: deadline ? AbortSignal.any([timeout, deadline]) : timeout,
    });
    if (!response.ok) throw new Error("Atlantic RPC transport unavailable");
    const reply = await response.json() as { result?: T; error?: { code?: number; message?: string } };
    if (reply?.error) {
      const { code, message } = reply.error;
      throw new RpcFailure(typeof code === "number" ? code : 0, typeof message === "string" ? message : "");
    }
    if (reply?.result === undefined) throw new Error("Atlantic RPC result missing");
    return reply.result;
  };
}

export function runtime(config: Deployment, signal?: AbortSignal) {
  const client = createPublicClient({
    chain: atlantic, transport: http(config.rpcUrl, { retryCount: 0, timeout: 12_000, fetchOptions: { signal } }),
  });
  const request = remote(config.rpcUrl, signal);
  return { config, client, request };
}

const knownChains = new Map<string, number>();

export async function checkChain(chain: Runtime): Promise<void> {
  if ((knownChains.get(chain.config.rpcUrl) ?? 0) > Date.now()) return;
  if (await chain.client.getChainId() !== ATLANTIC_CHAIN_ID) {
    throw new ApiError(503, "wrong_rpc_chain", "The configured RPC must connect to Pharos Atlantic.");
  }
  knownChains.set(chain.config.rpcUrl, Date.now() + 60_000);
}

export function tag(block: bigint): Hex {
  return numberToHex(block);
}

export async function exists(chain: Runtime, wallet: Address, block: "latest" | Hex = "latest"): Promise<boolean> {
  const proof = await chain.request<{ isExist?: unknown } | null>("eth_getProof", [wallet, [], block]);
  if (!proof || typeof proof.isExist !== "boolean") {
    throw new ApiError(503, "proof_unsupported", "The Atlantic RPC must return the account existence field.");
  }
  return proof.isExist;
}

export async function submission(chain: Runtime, raw: Hex, expected: Hex): Promise<"accepted" | "refused" | "uncertain"> {
  try {
    const hash = await chain.request<unknown>("eth_sendRawTransaction", [raw]);
    return typeof hash === "string" && hash.toLowerCase() === expected.toLowerCase() ? "accepted" : "uncertain";
  } catch (error) {
    if (error instanceof RpcFailure) {
      if (/^(?:already known(?: transaction)?|known transaction|already exists)(?:[.:]|$)/i.test(error.rpcMessage.trim())) return "accepted";
      if (error.rpcCode === -32602 ||
          /insufficient funds|invalid sender|intrinsic gas too low/i.test(error.rpcMessage)) return "refused";
    }
    return "uncertain";
  }
}

export type RawTransaction = {
  hash: Hex; from: Address; to: Address | null; input: Hex; nonce: Hex; value: Hex; type: Hex; payer?: Address;
  gas?: Hex; gasPrice?: Hex; maxFeePerGas?: Hex; maxPriorityFeePerGas?: Hex; chainId?: Hex; accessList?: unknown[];
  blockHash?: Hex; blockNumber?: Hex; transactionIndex?: Hex;
};

export type RawLog = {
  address: Address; data: Hex; topics: [] | [Hex, ...Hex[]]; blockNumber: Hex; blockHash: Hex; transactionHash: Hex; logIndex: Hex;
};

export type RawReceipt = {
  transactionHash: Hex; from: Address; to: Address | null; blockHash: Hex; blockNumber: Hex; transactionIndex: Hex;
  type: Hex; status: Hex; gasUsed: Hex; effectiveGasPrice: Hex; payer?: Address; logs: RawLog[];
};

export const rawReceipt = (chain: Runtime, hash: Hex) => chain.request<RawReceipt | null>("eth_getTransactionReceipt", [hash]);
export const rawTransaction = (chain: Runtime, hash: Hex) => chain.request<RawTransaction | null>("eth_getTransactionByHash", [hash]);
export const finalizedBlock = (chain: Runtime) => chain.client.getBlock({ blockTag: "finalized" });

export async function historicalBalance(chain: Runtime, wallet: Address, block: bigint): Promise<bigint> {
  return chain.client.getBalance({ address: wallet, blockNumber: block });
}

export function lockedBalance(chain: Runtime, blockNumber: bigint, payer = chain.config.sponsor): Promise<bigint> {
  return chain.client.readContract({
    address: chain.config.registry, abi: registryAbi, functionName: "lockedBalanceOf", args: [payer], blockNumber,
  });
}

export function quota(chain: Runtime, wallet: Address, blockNumber?: bigint) {
  return chain.client.readContract({
    address: chain.config.sponsor, abi: sponsorAbi, functionName: "quotas", args: [wallet], blockNumber,
  });
}

export function isHash(value: unknown): value is Hex {
  return typeof value === "string" && value.length === 66 && isHex(value, { strict: true });
}
