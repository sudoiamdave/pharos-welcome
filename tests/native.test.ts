import { describe, expect, expectTypeOf, it } from 'vitest'
import { concatHex, toRlp, fromRlp, zeroAddress, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import type { SponsorQuote } from '../src/lib/model'
import {
  decodeSignedSponsoredTransaction,
  encodeSponsoredTransaction,
  nativeSigningHash,
  parseNativeFields,
  serializeNativeFields,
  signSponsoredTransaction,
  type NativeFields,
} from '../src/lib/native'

const reference = {
  // Confirmed Atlantic transaction, returned by debug_getRawTransaction.
  raw: '0x53f87f830a82312b80843b9aca0082d2f094dca57ed3cdc69629133496156213504c0eea7cbe8080c0940873e89858d3b08da1b7bd63a8846a12ffdb13568080a090796441cc8553441be24ae19d35149655a7a1b0673ee7037ae0f348827e8844a05a8ed6a185d588481123021d5296504fd6ae00ac984394f0defb76f29dfe6087',
  hash: '0xdf7effa6cf87895f4956df3d1e2605d39351b17a35627bec7c1f48644ca48c3d',
  digest: '0x31fc253f17600322abf73ac4408d5593043064e7e0e608f8f7d471cc71a8b816',
  sender: '0xdca57ed3cdc69629133496156213504c0eea7cbe',
  payer: '0x0873e89858d3b08da1b7bd63a8846a12ffdb1356',
} as const

describe('native sponsored envelopes', () => {
  it('decodes and reproduces the signing digest for a confirmed Atlantic transaction', async () => {
    const { fields, signature, sender, hash } = await decodeSignedSponsoredTransaction(reference.raw)
    expect(sender.toLowerCase()).toBe(reference.sender)
    expect(hash).toBe(reference.hash)
    expect(nativeSigningHash(fields)).toBe(reference.digest)
    expect(fields).toMatchObject({
      chainId: 688689,
      nonce: 43n,
      maxPriorityFeePerGas: 0n,
      maxFeePerGas: 1_000_000_000n,
      gasLimit: 54_000n,
      value: 0n,
      data: '0x',
      payerData: '0x',
      accessList: [],
    })
    expect(fields.payer.toLowerCase()).toBe(reference.payer)
    expect(encodeSponsoredTransaction(fields, signature)).toBe(reference.raw)
  })

  it('preserves exact fee quantities, access lists and payer data through JSON and signing', async () => {
    expectTypeOf<SponsorQuote['transaction']>().toEqualTypeOf<ReturnType<typeof serializeNativeFields>>()
    const account = privateKeyToAccount(generatePrivateKey())
    const fields: NativeFields = {
      chainId: 688689,
      nonce: 2n ** 60n,
      maxPriorityFeePerGas: 2n,
      maxFeePerGas: 2n ** 60n + 1n,
      gasLimit: 120_000n,
      to: reference.sender,
      value: 0n,
      data: '0x12345678',
      payer: reference.payer,
      payerData: '0xa0b1',
      accessList: [{
        address: reference.payer,
        storageKeys: ['0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
      }],
    }
    const parsed = parseNativeFields(JSON.parse(JSON.stringify(serializeNativeFields(fields))))
    expect(parsed).toEqual(fields)
    const raw = await signSponsoredTransaction(parsed, account)
    const decoded = await decodeSignedSponsoredTransaction(raw)
    expect(decoded.fields).toEqual(fields)
    expect(decoded.sender).toBe(account.address)
    const anotherPayerData = { ...fields, payerData: '0xa0b2' } as const
    expect(nativeSigningHash(anotherPayerData)).not.toBe(nativeSigningHash(fields))
  })

  it('rejects wrong transaction types, extra bytes and noncanonical RLP integers', async () => {
    const body = `0x${reference.raw.slice(4)}` as Hex
    await expect(decodeSignedSponsoredTransaction(concatHex(['0x02', body]))).rejects.toThrow(/0x53/)
    await expect(decodeSignedSponsoredTransaction(concatHex([reference.raw, '0x00']))).rejects.toThrow()
    const parsed = fromRlp(body)
    if (!Array.isArray(parsed)) throw new Error('Invalid reference fixture')
    const updated = parsed.map((field, index) => index === 1 ? '0x002b' as const : field)
    await expect(decodeSignedSponsoredTransaction(concatHex(['0x53', toRlp(updated)]))).rejects.toThrow()
  })

  it('rejects an invalid payer, out-of-range amounts and non-decimal JSON quantities', async () => {
    const { fields } = await decodeSignedSponsoredTransaction(reference.raw)
    const json = serializeNativeFields(fields)
    expect(() => parseNativeFields({ ...json, payer: zeroAddress })).toThrow(/payer/)
    expect(() => parseNativeFields({ ...json, nonce: (2n ** 64n).toString() })).toThrow(/nonce/)
    expect(() => parseNativeFields({ ...json, value: '0x00' })).toThrow(/value/)
    expect(() => parseNativeFields({ ...json, maxPriorityFeePerGas: '1000000001' })).toThrow(/fee/i)
    expect(() => parseNativeFields({ ...json, payerData: '0x0' })).toThrow(/payerData/)
  })

  it('rejects a digest signature from an unexpected wallet', async () => {
    const { fields } = await decodeSignedSponsoredTransaction(reference.raw)
    const expected = privateKeyToAccount(generatePrivateKey())
    const other = privateKeyToAccount(generatePrivateKey())
    await expect(signSponsoredTransaction(fields, { address: expected.address, sign: other.sign }))
      .rejects.toThrow(/signer/)
  })

  it('encodes the transaction fields selected when signing started', async () => {
    const { fields } = await decodeSignedSponsoredTransaction(reference.raw)
    const account = privateKeyToAccount(generatePrivateKey())
    const storageKey = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const storageKeys: Hex[] = [storageKey]
    const draft = { ...fields, accessList: [{ address: fields.to, storageKeys }] }

    const pending = signSponsoredTransaction(draft, account)
    draft.maxFeePerGas += 1n
    storageKeys.push('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')

    const decoded = await decodeSignedSponsoredTransaction(await pending)
    expect(decoded.fields.maxFeePerGas).toBe(fields.maxFeePerGas)
    expect(decoded.fields.accessList).toEqual([{ address: fields.to, storageKeys: [storageKey] }])
    expect(decoded.sender).toBe(account.address)
  })

  it('checks the signature against the signer selected when signing started', async () => {
    const { fields } = await decodeSignedSponsoredTransaction(reference.raw)
    const account = privateKeyToAccount(generatePrivateKey())
    const signer = { address: account.address, sign: account.sign }

    const pending = signSponsoredTransaction(fields, signer)
    signer.address = privateKeyToAccount(generatePrivateKey()).address

    const result = await decodeSignedSponsoredTransaction(await pending)
    expect(result.sender).toBe(account.address)
  })
})
