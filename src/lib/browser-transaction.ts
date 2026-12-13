import {
  isAddressEqual, keccak256, recoverTransactionAddress, serializeTransaction,
  type Address, type Hex, type Signature, type TransactionSerializableEIP1559,
} from "viem";
import { ATLANTIC_CHAIN_ID } from "./network";

export type BrowserTransfer = {
  nonce: number;
  to: Address;
  value: bigint;
  gas: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
};

export function browserTransferTransaction(transfer: BrowserTransfer): TransactionSerializableEIP1559 {
  return {
    type: "eip1559",
    chainId: ATLANTIC_CHAIN_ID,
    nonce: transfer.nonce,
    to: transfer.to,
    value: transfer.value,
    gas: transfer.gas,
    maxFeePerGas: transfer.maxFeePerGas,
    maxPriorityFeePerGas: transfer.maxPriorityFeePerGas,
    data: "0x",
    accessList: [],
  };
}

export function browserTransferSigningHash(transfer: BrowserTransfer): Hex {
  return keccak256(serializeTransaction(browserTransferTransaction(transfer)));
}

export async function assembleBrowserTransfer(
  transfer: BrowserTransfer, signature: Signature, address: Address,
): Promise<Hex> {
  const raw = serializeTransaction(browserTransferTransaction(transfer), signature);
  if (!isAddressEqual(await recoverTransactionAddress({ serializedTransaction: raw }), address)) {
    throw new Error("The browser wallet signature does not match the connected account.");
  }
  return raw;
}
