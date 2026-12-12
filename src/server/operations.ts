import type { Address, Hex } from "viem";
import type { ActionId, TransactionRecord } from "../lib/model";

export type Operation = {
  network: string; hash: Hex; wallet: Address; action: ActionId; raw: Hex;
  nonce: string; expiry?: number; record: TransactionRecord; status: TransactionRecord["status"];
  updated: number; last_attempt: number; quoteId?: string; submissions?: number;
  refusedBeforeInclusion?: true; retryableBeforeReceipt?: true;
};

export const expiredQuoteMessage = "The quote expired before a finalized receipt appeared.";
export const refusedQuoteMessage = "The RPC rejected this request before a receipt was available.";

export function rejectedWithoutReceipt(record: TransactionRecord, note: string, retryable: boolean, updated = Date.now()) {
  const status = "rejected" as const;
  return {
    status, updated, record: { ...record, status, note },
    ...(retryable ? { retryableBeforeReceipt: true as const } : {}),
  };
}
