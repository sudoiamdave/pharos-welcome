import { isAddressEqual, keccak256, parseTransaction, recoverTransactionAddress, type Address, type Hex, type TransactionSerializedEIP1559 } from "viem";
import type { ActivationState } from "../lib/model";
import { ATLANTIC_CHAIN_ID } from "../lib/network";
import { ApiError } from "./http";

type Sweep = NonNullable<ActivationState["sweep"]>;
const gas = 21_000n;

export function buildSweep(to: Address, grant: bigint, price: bigint, nonce: number): Sweep {
  if (price <= 0n || grant <= gas * price) {
    throw new ApiError(503, "activation_grant_low", "The activation grant cannot cover the return transfer.");
  }
  // Return exactly the activation grant. Any PHRS the wallet already held is
  // preserved, so an earlier faucet claim cannot block activation.
  return { to, valueWei: String(grant - gas * price), gas: String(gas), priceWei: String(price), nonce };
}

export async function verifySweep(raw: Hex, wallet: Address, sweep: Sweep): Promise<Hex> {
  if (!raw.startsWith("0x02")) throw new ApiError(400, "invalid_sweep", "Sign the quoted activation transfer.");
  try {
    const serializedTransaction = raw as TransactionSerializedEIP1559;
    const tx = parseTransaction(serializedTransaction);
    const price = BigInt(sweep.priceWei);
    if (tx.chainId !== ATLANTIC_CHAIN_ID || tx.nonce !== sweep.nonce || tx.gas !== gas ||
        tx.maxFeePerGas !== price || tx.maxPriorityFeePerGas !== price ||
        !tx.to || !isAddressEqual(tx.to, sweep.to) || tx.value !== BigInt(sweep.valueWei) ||
        (tx.data && tx.data !== "0x") || tx.accessList?.length) throw new Error("Quote mismatch");
    if (!isAddressEqual(await recoverTransactionAddress({ serializedTransaction }), wallet)) throw new Error("Signer mismatch");
    return keccak256(raw);
  } catch {
    throw new ApiError(400, "invalid_sweep", "Sign the quoted activation transfer with the connected wallet.");
  }
}
