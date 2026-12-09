import { keccak256 } from 'viem';
import { afterEach, expect, it, vi } from 'vitest';
import { connectAtlantic, submitRaw } from '../scripts/atlantic';
import { reconcileIsolatedFee } from '../scripts/atlantic-evidence';
import { ATLANTIC_CHAIN_ID, ATLANTIC_RPC } from '../src/lib/network';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it.each([undefined, ATLANTIC_RPC])('connects to the public Atlantic RPC with override %s', async (override) => {
  vi.stubEnv('ATLANTIC_RPC_URL', override);
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    expect(new URL(request.url).origin).toBe(ATLANTIC_RPC);
    const { id, method } = await request.json();
    expect(method).toBe('eth_chainId');
    return Response.json({ jsonrpc: '2.0', id, result: '0xa8231' });
  });

  const { publicClient } = await connectAtlantic();
  expect(publicClient.chain.id).toBe(ATLANTIC_CHAIN_ID);
  expect(transport).toHaveBeenCalledOnce();
});

it('records the signed transaction hash before an uncertain submission', async () => {
  vi.stubEnv('ATLANTIC_RPC_URL', ATLANTIC_RPC);
  const recordHash = vi.fn();
  const raw = '0x02';
  const expected = keccak256(raw);
  const observations: unknown[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const { id, method, params } = await new Request(input, init).json();
    if (method === 'eth_chainId') return Response.json({ jsonrpc: '2.0', id, result: '0xa8231' });
    observations.push({ method, params, saved: recordHash.mock.calls.flat() });
    throw new Error('Lost RPC response');
  });

  const { publicClient } = await connectAtlantic();
  await expect(submitRaw(publicClient, raw, recordHash)).rejects.toThrow();
  expect(observations).toEqual([{ method: 'eth_sendRawTransaction', params: [raw], saved: [expected] }]);
});

it('attributes a reverted native transaction to the sponsor when its authorization and vault debit agree', () => {
  expect(reconcileIsolatedFee({
    native: true, approved: true, gasUsed: 42_497n, gasPrice: 1_000_000_000n,
    senderBefore: 0n, senderAfter: 0n, vaultBefore: 9_000_000_000_000_000_000n,
    vaultAfter: 8_999_957_503_000_000_000n, registryLogCount: 0,
  })).toEqual({ payer: 'sponsor', feeWei: 42_497_000_000_000n });
});

it('leaves the sponsor fee unresolved when the registry has other activity', () => {
  expect(reconcileIsolatedFee({
    native: true, approved: true, gasUsed: 42_497n, gasPrice: 1_000_000_000n,
    senderBefore: 0n, senderAfter: 0n, vaultBefore: 9_000_000_000_000_000_000n,
    vaultAfter: 8_999_957_503_000_000_000n, registryLogCount: 1,
  }).payer).toBe('unresolved');
});

it('attributes a rejected native transaction to its sender only if the sender balance and vault agree', () => {
  const fee = {
    native: true, approved: false, gasUsed: 33_124n, gasPrice: 1_000_000_000n,
    senderBefore: 1_000_000_000_000_000n, senderAfter: 966_876_000_000_000n,
    vaultBefore: 9_000_000_000_000_000_000n, vaultAfter: 9_000_000_000_000_000_000n, registryLogCount: 0,
  };
  expect(reconcileIsolatedFee(fee)).toEqual({ payer: 'sender', feeWei: 33_124_000_000_000n });
  expect(reconcileIsolatedFee({ ...fee, vaultAfter: 8_999_999_999_999_999_999n }).payer).toBe('unresolved');
  expect(reconcileIsolatedFee({ ...fee, native: false, approved: true }).payer).toBe('sender');
});
