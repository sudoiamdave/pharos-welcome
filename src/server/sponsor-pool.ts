import { isAddressEqual } from "viem";
import { registryAbi, sponsorAbi } from "../lib/contracts";
import { lockedBalance, type Runtime } from "./chain";

export function vaultSupportsSponsorship({ locked, maxPrice, pending, minimum, verifiedFeeCap }: {
  locked: bigint; maxPrice: bigint; pending: bigint; minimum: bigint | null; verifiedFeeCap: bigint | null;
}) {
  return minimum !== null && minimum > 0n && locked >= minimum && pending === 0n &&
    verifiedFeeCap !== null && maxPrice > 0n && maxPrice === verifiedFeeCap;
}

export async function sponsorAvailable(chain: Runtime, head: { number: bigint; baseFeePerGas: bigint | null }) {
  const { sponsor, registry, vaultMinimum, vaultFeeCap, issuer } = chain.config;
  const { number: blockNumber, baseFeePerGas } = head;
  if (!issuer || vaultMinimum === null || vaultFeeCap === null || !baseFeePerGas ||
      baseFeePerGas < 0n || baseFeePerGas > vaultFeeCap) return false;

  const [locked, maxPrice, pending, paused, onChainIssuer] = await Promise.all([
    lockedBalance(chain, blockNumber),
    chain.client.readContract({ address: registry, abi: registryAbi, functionName: "maxGasPriceOf", args: [sponsor], blockNumber }),
    chain.client.readContract({ address: registry, abi: registryAbi, functionName: "withdrawalOf", args: [sponsor], blockNumber }),
    chain.client.readContract({ address: sponsor, abi: sponsorAbi, functionName: "paused", blockNumber }),
    chain.client.readContract({ address: sponsor, abi: sponsorAbi, functionName: "issuer", blockNumber }),
  ]);
  return !paused && isAddressEqual(onChainIssuer, issuer.address) && vaultSupportsSponsorship({
    locked, maxPrice, pending: pending[0], minimum: vaultMinimum, verifiedFeeCap: vaultFeeCap,
  });
}
