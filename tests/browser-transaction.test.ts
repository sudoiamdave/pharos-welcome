import { describe, expect, it } from "vitest";
import { parseSignature } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  assembleBrowserTransfer, browserTransferSigningHash, type BrowserTransfer,
} from "../src/lib/browser-transaction";
import { ATLANTIC_CHAIN_ID } from "../src/lib/network";

describe("browser wallet activation transfers", () => {
  it("reconstructs the exact EIP-1559 transfer a local signer would produce", async () => {
    const account = privateKeyToAccount(generatePrivateKey());
    const transfer: BrowserTransfer = {
      nonce: 0,
      to: account.address,
      value: 978_999_000_000_000n,
      gas: 21_000n,
      maxFeePerGas: 1_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
    };
    const signature = await account.sign({ hash: browserTransferSigningHash(transfer) });
    const raw = await assembleBrowserTransfer(transfer, parseSignature(signature), account.address);
    const expected = await account.signTransaction({
      type: "eip1559",
      chainId: ATLANTIC_CHAIN_ID,
      nonce: transfer.nonce,
      to: transfer.to,
      value: transfer.value,
      gas: transfer.gas,
      maxFeePerGas: transfer.maxFeePerGas,
      maxPriorityFeePerGas: transfer.maxPriorityFeePerGas,
    });
    expect(raw).toBe(expected);
  });

  it("rejects a signature from a different account", async () => {
    const signer = privateKeyToAccount(generatePrivateKey());
    const other = privateKeyToAccount(generatePrivateKey());
    const transfer: BrowserTransfer = {
      nonce: 0,
      to: signer.address,
      value: 1n,
      gas: 21_000n,
      maxFeePerGas: 1_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
    };
    const signature = await signer.sign({ hash: browserTransferSigningHash(transfer) });
    await expect(assembleBrowserTransfer(transfer, parseSignature(signature), other.address))
      .rejects.toThrow("does not match the connected account");
  });
});
