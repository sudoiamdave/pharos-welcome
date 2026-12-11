import { padHex } from "viem";
import { registryAbi } from "../lib/contracts";
import { FAUCET_SPONSOR } from "../lib/network";
import type { RawLog, RawReceipt, RawTransaction, Runtime } from "./chain";

// The campaign warmup confirmed registration with this gas limit and empty payerData.
export const faucetRegistrationGas = 100_000n;
const faucetApprovalTopic = "0x7aeb3a6fc5527c1e9210b99d13a68b8456610b8d2d24aa64cf8ae060a911f372";

export function faucetApprovalLog(log: RawLog): boolean {
  return log.address.toLowerCase() === FAUCET_SPONSOR && log.topics[0] === faucetApprovalTopic;
}

export function faucetApprovalMatches(tx: RawTransaction, receipt: RawReceipt): boolean {
  const sender = padHex(tx.from, { size: 32 }).toLowerCase();
  return receipt.logs.some((log) => faucetApprovalLog(log) && log.topics[1]?.toLowerCase() === sender
    && log.transactionHash.toLowerCase() === tx.hash.toLowerCase()
    && log.blockHash.toLowerCase() === receipt.blockHash.toLowerCase()
    && log.blockNumber === receipt.blockNumber);
}

export async function faucetAvailable(chain: Runtime, head: { number: bigint; baseFeePerGas: bigint | null }) {
  const price = head.baseFeePerGas;
  if (!price || price <= 0n) return false;
  const registry = {
    address: chain.config.registry, abi: registryAbi,
    args: [FAUCET_SPONSOR] as const, blockNumber: head.number,
  };
  const [locked, cap, pending] = await Promise.all([
    chain.client.readContract({ ...registry, functionName: "lockedBalanceOf" }),
    chain.client.readContract({ ...registry, functionName: "maxGasPriceOf" }),
    chain.client.readContract({ ...registry, functionName: "withdrawalOf" }),
  ]);
  return pending[0] === 0n && price <= cap && locked >= price * faucetRegistrationGas;
}
