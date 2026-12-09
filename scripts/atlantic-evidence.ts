type IsolatedFee = {
  native: boolean;
  approved: boolean;
  gasUsed: bigint;
  gasPrice: bigint;
  senderBefore: bigint;
  senderAfter: bigint;
  vaultBefore: bigint;
  vaultAfter: bigint;
  registryLogCount: number;
};

export function reconcileIsolatedFee(proof: IsolatedFee): {
  payer: "sponsor" | "sender" | "unresolved";
  feeWei: bigint;
} {
  const feeWei = proof.gasUsed * proof.gasPrice;
  const senderDebit = proof.senderBefore - proof.senderAfter;
  const vaultDebit = proof.vaultBefore - proof.vaultAfter;
  if (feeWei <= 0n || (proof.native && proof.registryLogCount !== 0)) return { payer: "unresolved", feeWei };
  if (proof.native && proof.approved) {
    return { payer: senderDebit === 0n && vaultDebit === feeWei ? "sponsor" : "unresolved", feeWei };
  }
  return { payer: senderDebit === feeWei && vaultDebit === 0n ? "sender" : "unresolved", feeWei };
}
