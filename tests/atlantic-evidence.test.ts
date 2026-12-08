import { expect, it } from 'vitest';
import { reconcileIsolatedFee } from '../scripts/atlantic-evidence';

it('attributes a reverted native transaction to the sponsor when its authorization and vault debit agree', () => {
  expect(reconcileIsolatedFee({
    native: true, approved: true, gasUsed: 42_497n, gasPrice: 1_000_000_000n,
    senderBefore: 0n, senderAfter: 0n, vaultBefore: 9_000_000_000_000_000_000n,
    vaultAfter: 8_999_957_503_000_000_000n,
  })).toEqual({ payer: 'sponsor', feeWei: 42_497_000_000_000n });
});

it('attributes a rejected native transaction to its sender only if the sender balance and vault agree', () => {
  const fee = {
    native: true, approved: false, gasUsed: 33_124n, gasPrice: 1_000_000_000n,
    senderBefore: 1_000_000_000_000_000n, senderAfter: 966_876_000_000_000n,
    vaultBefore: 9_000_000_000_000_000_000n, vaultAfter: 9_000_000_000_000_000_000n,
  };
  expect(reconcileIsolatedFee(fee)).toEqual({ payer: 'sender', feeWei: 33_124_000_000_000n });
  expect(reconcileIsolatedFee({ ...fee, vaultAfter: 8_999_999_999_999_999_999n }).payer).toBe('unresolved');
  expect(reconcileIsolatedFee({ ...fee, native: false, approved: true }).payer).toBe('sender');
});
