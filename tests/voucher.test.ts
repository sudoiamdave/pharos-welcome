import { expect, it } from 'vitest'
import { hashTypedData, recoverTypedDataAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { issueVoucher, parseVoucherData, paymentContext, voucherTypedData } from '../src/lib/voucher'
import type { NativeFields } from '../src/lib/native'

const fields: NativeFields = {
  chainId: 688689,
  nonce: 7n,
  maxPriorityFeePerGas: 0n,
  maxFeePerGas: 1_000_000_000n,
  gasLimit: 130_000n,
  to: '0xdca57ed3cdc69629133496156213504c0eea7cbe',
  value: 0n,
  data: '0x12345678',
  payer: '0x0873e89858d3b08da1b7bd63a8846a12ffdb1356',
  payerData: '0x',
}

it('packs a single expiry and a canonical voucher signature accepted by its typed domain', async () => {
  const issuer = privateKeyToAccount(generatePrivateKey())
  const sender = privateKeyToAccount(generatePrivateKey()).address
  const expiry = 1800000000n
  const data = await issueVoucher(fields, sender, expiry, issuer)
  const parsed = parseVoucherData(data)
  const typed = voucherTypedData(fields, sender, expiry)
  expect(data.slice(0, 18)).toBe('0x000000006b49d200')
  expect(data.length).toBe(148)
  expect(parsed.expiry).toBe(expiry)
  expect(parsed.signature.slice(-2)).toMatch(/^(1b|1c)$/)
  expect(await recoverTypedDataAddress({ ...typed, signature: parsed.signature })).toBe(issuer.address)
  expect(paymentContext({ ...fields, payerData: data }, sender)).toEqual({
    chainId: 688689n,
    sender,
    nonce: 7n,
    gasLimit: 130000n,
    maxFeePerGas: 1000000000n,
    maxPriorityFeePerGas: 0n,
    calls: [{ to: fields.to, value: 0n, data: '0x12345678' }],
    payerData: data,
  })
})

it('binds the voucher to value, calldata, sender, fees, nonce, expiry and the actual sponsor', () => {
  const [sender, other] = [
    '0xaabbccddaabbccddaabbccddaabbccddaabbccdd',
    '0xaabbccddaabbccddaabbccddaabbccddaabbccee',
  ] as const
  const expiry = 1800000000n
  const hash = hashTypedData(voucherTypedData(fields, sender, expiry))
  const variants = [
    { ...fields, to: other },
    { ...fields, data: '0x12345679' as const },
    { ...fields, value: 1n },
    { ...fields, chainId: 1 },
    { ...fields, payer: other },
    { ...fields, nonce: 8n },
    { ...fields, gasLimit: 130001n },
    { ...fields, maxFeePerGas: 1_000_000_001n },
    { ...fields, maxPriorityFeePerGas: 1n },
  ]
  for (const variant of variants) {
    expect(hashTypedData(voucherTypedData(variant, sender, expiry))).not.toBe(hash)
  }
  expect(hashTypedData(voucherTypedData(fields, other, expiry))).not.toBe(hash)
  expect(hashTypedData(voucherTypedData(fields, sender, expiry + 1n))).not.toBe(hash)
  expect(() => voucherTypedData(fields, sender, 0n)).toThrow(/expiry/)
  expect(() => parseVoucherData('0x00')).toThrow(/voucher/)
})
