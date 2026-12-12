import {
  concatHex,
  fromRlp,
  isAddress,
  keccak256,
  numberToHex,
  parseSignature,
  recoverAddress,
  toRlp,
  zeroAddress,
  type AccessList,
  type Address,
  type Hex,
} from 'viem'

export const NATIVE_TRANSACTION_TYPE = '0x53'

const max64 = (1n << 64n) - 1n
const max256 = (1n << 256n) - 1n
const curveOrder = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n

export type NativeFields = {
  chainId: number
  nonce: bigint
  maxPriorityFeePerGas: bigint
  maxFeePerGas: bigint
  gasLimit: bigint
  to: Address
  value: bigint
  data: Hex
  payer: Address
  payerData: Hex
  accessList?: AccessList
}

export type NativeFieldsJSON = Omit<NativeFields, 'nonce' | 'maxPriorityFeePerGas' | 'maxFeePerGas' | 'gasLimit' | 'value'> & {
  nonce: string
  maxPriorityFeePerGas: string
  maxFeePerGas: string
  gasLimit: string
  value: string
}

export type DigestSigner = {
  address: Address
  sign: (parameters: { hash: Hex }) => Promise<Hex>
}

export type NativeSignature = { yParity: 0 | 1; r: Hex; s: Hex }

function record(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Invalid ${name}`)
  }
  return value as Record<string, unknown>
}

function address(value: unknown, name: string): Address {
  if (typeof value !== 'string' || !isAddress(value, { strict: false })) {
    throw new Error(`Invalid ${name} address`)
  }
  return value.toLowerCase() as Address
}

function bytes(value: unknown, name: string, size?: number): Hex {
  if (typeof value !== 'string' || !/^0x(?:[\da-f]{2})*$/i.test(value)
    || (size !== undefined && value.length !== 2 + size * 2)) {
    throw new Error(`Invalid ${name} bytes`)
  }
  return value.toLowerCase() as Hex
}

function uint(value: unknown, name: string, max = max64): bigint {
  if (typeof value !== 'bigint' || value < 0n || value > max) {
    throw new Error(`Invalid ${name} amount`)
  }
  return value
}

function decimal(value: unknown, name: string, max = max64): bigint {
  if (typeof value !== 'string' || value.length > 78 || !/^(?:0|[1-9][0-9]*)$/.test(value)) {
    throw new Error(`Invalid ${name} decimal amount`)
  }
  return uint(BigInt(value), name, max)
}

function parseAccessList(value: unknown): AccessList {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error('Invalid access list')
  return value.map((entry: unknown) => {
    const item = record(entry, 'access list entry')
    if (!Array.isArray(item.storageKeys)) throw new Error('Invalid access list storage keys')
    return {
      address: address(item.address, 'access list'),
      storageKeys: item.storageKeys.map((key: unknown) => bytes(key, 'storage key', 32)),
    }
  })
}

function checkFields(fields: NativeFields): NativeFields {
  if (!Number.isSafeInteger(fields.chainId) || fields.chainId < 1) throw new Error('Invalid chainId')
  const priority = uint(fields.maxPriorityFeePerGas, 'maxPriorityFeePerGas')
  const fee = uint(fields.maxFeePerGas, 'maxFeePerGas')
  if (priority > fee) throw new Error('Priority fee exceeds maximum fee')
  const gasLimit = uint(fields.gasLimit, 'gasLimit')
  if (gasLimit === 0n) throw new Error('Invalid gasLimit amount')
  const payer = address(fields.payer, 'payer')
  if (payer === zeroAddress) throw new Error('Invalid payer address')
  return {
    chainId: fields.chainId,
    nonce: uint(fields.nonce, 'nonce'),
    maxPriorityFeePerGas: priority,
    maxFeePerGas: fee,
    gasLimit,
    to: address(fields.to, 'recipient'),
    value: uint(fields.value, 'value', max256),
    data: bytes(fields.data, 'data'),
    payer,
    payerData: bytes(fields.payerData, 'payerData'),
    accessList: parseAccessList(fields.accessList),
  }
}

export function parseNativeFields(value: unknown): NativeFields {
  const fields = record(value, 'sponsored transaction')
  if (typeof fields.chainId !== 'number') throw new Error('Invalid chainId')
  return checkFields({
    chainId: fields.chainId,
    nonce: decimal(fields.nonce, 'nonce'),
    maxPriorityFeePerGas: decimal(fields.maxPriorityFeePerGas, 'maxPriorityFeePerGas'),
    maxFeePerGas: decimal(fields.maxFeePerGas, 'maxFeePerGas'),
    gasLimit: decimal(fields.gasLimit, 'gasLimit'),
    to: address(fields.to, 'recipient'),
    value: decimal(fields.value, 'value', max256),
    data: bytes(fields.data, 'data'),
    payer: address(fields.payer, 'payer'),
    payerData: bytes(fields.payerData, 'payerData'),
    accessList: parseAccessList(fields.accessList),
  })
}

export function serializeNativeFields(fields: NativeFields): NativeFieldsJSON {
  const checked = checkFields(fields)
  return {
    ...checked,
    nonce: checked.nonce.toString(),
    maxPriorityFeePerGas: checked.maxPriorityFeePerGas.toString(),
    maxFeePerGas: checked.maxFeePerGas.toString(),
    gasLimit: checked.gasLimit.toString(),
    value: checked.value.toString(),
  }
}

function rlpInteger(value: bigint): Hex {
  return value === 0n ? '0x' : numberToHex(value)
}

function readRlpInteger(value: unknown, name: string, max = max64): bigint {
  const hex = bytes(value, name)
  if (hex.startsWith('0x00') || hex.length > 66) throw new Error(`Invalid ${name} RLP integer`)
  return uint(hex === '0x' ? 0n : BigInt(hex), name, max)
}

function rlpUnsigned(fields: NativeFields) {
  const valid = checkFields(fields)
  return [
    rlpInteger(BigInt(valid.chainId)),
    rlpInteger(valid.nonce),
    rlpInteger(valid.maxPriorityFeePerGas),
    rlpInteger(valid.maxFeePerGas),
    rlpInteger(valid.gasLimit),
    valid.to,
    rlpInteger(valid.value),
    valid.data,
    (valid.accessList ?? []).map(({ address, storageKeys }) => [address, [...storageKeys]]),
    valid.payer,
    valid.payerData,
  ]
}

export function nativeSigningHash(fields: NativeFields): Hex {
  return keccak256(concatHex([NATIVE_TRANSACTION_TYPE, toRlp(rlpUnsigned(fields))]))
}

function checkSignature(signature: { yParity?: number; r: Hex; s: Hex }): NativeSignature {
  const r = BigInt(bytes(signature.r, 'signature r', 32))
  const s = BigInt(bytes(signature.s, 'signature s', 32))
  if ((signature.yParity !== 0 && signature.yParity !== 1) || r < 1n || r >= curveOrder
    || s < 1n || s > curveOrder / 2n) {
    throw new Error('Invalid canonical sender signature')
  }
  return { yParity: signature.yParity, r: numberToHex(r, { size: 32 }), s: numberToHex(s, { size: 32 }) }
}

export function encodeSponsoredTransaction(fields: NativeFields, signature: NativeSignature): Hex {
  const valid = checkSignature(signature)
  return concatHex([NATIVE_TRANSACTION_TYPE, toRlp([
    ...rlpUnsigned(fields),
    rlpInteger(BigInt(valid.yParity)),
    rlpInteger(BigInt(valid.r)),
    rlpInteger(BigInt(valid.s)),
  ])])
}

export async function signSponsoredTransaction(fields: NativeFields, signer: DigestSigner): Promise<Hex> {
  const snapshot = checkFields(fields)
  const signerAddress = address(signer.address, 'signer')
  const hash = nativeSigningHash(snapshot)
  const signature = checkSignature(parseSignature(bytes(await signer.sign({ hash }), 'sender signature', 65)))
  const sender = await recoverAddress({ hash, signature })
  if (sender.toLowerCase() !== signerAddress) {
    throw new Error('Digest signature does not match the selected signer')
  }
  return encodeSponsoredTransaction(snapshot, signature)
}

function decodeAccessList(value: unknown): AccessList {
  if (!Array.isArray(value)) throw new Error('Invalid RLP access list')
  return parseAccessList(value.map((item: unknown) => {
    if (!Array.isArray(item) || item.length !== 2) throw new Error('Invalid RLP access list entry')
    return { address: item[0], storageKeys: item[1] }
  }))
}

export async function decodeSignedSponsoredTransaction(raw: Hex) {
  const hex = bytes(raw, 'raw transaction')
  if (!hex.startsWith(NATIVE_TRANSACTION_TYPE)) throw new Error('Native transaction must have type 0x53')
  const parsed = fromRlp(`0x${hex.slice(4)}`)
  if (!Array.isArray(parsed) || parsed.length !== 14) throw new Error('Expected 14 native transaction fields')
  const fields = checkFields({
    chainId: Number(readRlpInteger(parsed[0], 'chainId')),
    nonce: readRlpInteger(parsed[1], 'nonce'),
    maxPriorityFeePerGas: readRlpInteger(parsed[2], 'maxPriorityFeePerGas'),
    maxFeePerGas: readRlpInteger(parsed[3], 'maxFeePerGas'),
    gasLimit: readRlpInteger(parsed[4], 'gasLimit'),
    to: address(parsed[5], 'recipient'),
    value: readRlpInteger(parsed[6], 'value', max256),
    data: bytes(parsed[7], 'data'),
    accessList: decodeAccessList(parsed[8]),
    payer: address(parsed[9], 'payer'),
    payerData: bytes(parsed[10], 'payerData'),
  })
  const yParity = Number(readRlpInteger(parsed[11], 'signature parity', 1n)) as 0 | 1
  const signature = checkSignature({
    yParity,
    r: numberToHex(readRlpInteger(parsed[12], 'signature r', max256), { size: 32 }),
    s: numberToHex(readRlpInteger(parsed[13], 'signature s', max256), { size: 32 }),
  })
  if (encodeSponsoredTransaction(fields, signature) !== hex) throw new Error('Noncanonical native transaction')
  const sender = await recoverAddress({ hash: nativeSigningHash(fields), signature })
  return { fields, signature, sender, hash: keccak256(hex) }
}
