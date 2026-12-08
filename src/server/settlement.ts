import type { TransactionRecord } from "../lib/model";

export type ReceiptObservation = {
  native: boolean;
  requestedSponsor: boolean;
  externalSponsor: boolean;
  approvalMatches: boolean;
  success: boolean;
  applicationEvent: boolean;
  approvalRequired: boolean;
  fee: bigint;
  senderPaidProven: boolean;
};

export function nativeApproval(item: ReceiptObservation): boolean {
  return item.native && item.requestedSponsor && item.approvalMatches;
}

export function reconcilesSponsor(previous: bigint, current: bigint, approved: ReceiptObservation[], ambiguousVaultActivity: boolean): boolean {
  return !ambiguousVaultActivity && approved.length > 0 && approved.every(nativeApproval) &&
    previous - current === approved.reduce((sum, item) => sum + item.fee, 0n);
}

export function classifyReceipt(item: ReceiptObservation, settled: boolean): Pick<TransactionRecord, "status" | "payer"> {
  if (nativeApproval(item)) {
    const success = item.success && item.applicationEvent;
    return { status: success ? "confirmed" : "failed", payer: settled ? "sponsor" : "unresolved" };
  }
  if (item.native) {
    if (item.externalSponsor && !item.approvalRequired && item.success && item.applicationEvent) {
      return { status: "confirmed", payer: "unresolved" };
    }
    return { status: "rejected", payer: item.senderPaidProven ? "sender" : "unresolved" };
  }
  return { status: item.success && item.applicationEvent && !item.approvalRequired ? "confirmed" : "failed", payer: "sender" };
}
