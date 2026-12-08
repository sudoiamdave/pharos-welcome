import { encodePacked, keccak256, type Address, type Hex, type LocalAccount } from "viem";
import type { NativeFields } from "./native";

const voucherTypes = {
  Voucher: [
    { name: "sender", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "target", type: "address" },
    { name: "value", type: "uint256" },
    { name: "callHash", type: "bytes32" },
    { name: "gasLimit", type: "uint64" },
    { name: "maxFeePerGas", type: "uint256" },
    { name: "maxPriorityFeePerGas", type: "uint256" },
    { name: "expiry", type: "uint64" },
  ],
} as const;

type VoucherFields = Omit<NativeFields, "payerData">;

export function voucherTypedData(fields: VoucherFields, sender: Address, expiry: bigint) {
  if (expiry <= 0n || expiry >= 1n << 64n) throw new Error("Invalid voucher expiry");
  return {
    domain: {
      name: "Pharos Welcome",
      version: "1",
      chainId: fields.chainId,
      verifyingContract: fields.payer,
    },
    types: voucherTypes,
    primaryType: "Voucher",
    message: {
      sender,
      nonce: fields.nonce,
      target: fields.to,
      value: fields.value,
      callHash: keccak256(fields.data),
      gasLimit: fields.gasLimit,
      maxFeePerGas: fields.maxFeePerGas,
      maxPriorityFeePerGas: fields.maxPriorityFeePerGas,
      expiry,
    },
  } as const;
}

export function parseVoucherData(data: Hex) {
  if (!/^0x[\da-f]{144}(?:1b|1c)$/i.test(data)) throw new Error("Invalid packed voucher");
  const expiry = BigInt(`0x${data.slice(2, 18)}`);
  if (expiry === 0n) throw new Error("Invalid voucher expiry");
  return { expiry, signature: `0x${data.slice(18)}` as Hex };
}

export async function issueVoucher(
  fields: VoucherFields,
  sender: Address,
  expiry: bigint,
  issuer: Pick<LocalAccount, "signTypedData">,
): Promise<Hex> {
  const signature = await issuer.signTypedData(voucherTypedData(fields, sender, expiry));
  const data = encodePacked(["uint64", "bytes"], [expiry, signature]);
  parseVoucherData(data);
  return data;
}

export function paymentContext(fields: NativeFields, sender: Address) {
  return {
    chainId: BigInt(fields.chainId),
    sender,
    nonce: fields.nonce,
    gasLimit: fields.gasLimit,
    maxFeePerGas: fields.maxFeePerGas,
    maxPriorityFeePerGas: fields.maxPriorityFeePerGas,
    calls: [{ to: fields.to, value: fields.value, data: fields.data }],
    payerData: fields.payerData,
  };
}
