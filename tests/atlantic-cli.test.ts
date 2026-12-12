import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keccak256 } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import manifest from "../deployments/atlantic.json";
import { loadDeployment, receiptFor, type AtlanticConnection } from "../scripts/atlantic";
import { ATLANTIC_CHAIN_ID, SPONSOR_REGISTRY } from "../src/lib/network";

let directory: string;
const transactionHash = `0x${"ab".repeat(32)}` as const;
const blockHash = `0x${"cd".repeat(32)}` as const;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "pharos-cli-"));
  vi.stubEnv("ATLANTIC_DEPLOYMENT_JSON", join(directory, "atlantic.json"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

it.each([{ constructorArguments: "123456789" }, { deployedAt: "not a block" }, { transactions: 123 }])(
  "rejects malformed deployment fields %j",
  (changed) => {
    writeFileSync(join(directory, "atlantic.json"), JSON.stringify({ ...manifest, ...changed }));
    expect(() => loadDeployment()).toThrow("Invalid Atlantic deployment manifest");
  },
);

it("reads the same finalized receipt for an uppercase hash", async () => {
  const uppercase = `0x${transactionHash.slice(2).toUpperCase()}` as const;
  const receipt = { blockHash, transactionHash, status: "0x1", blockNumber: "0x1" };
  const client = {
    waitForTransactionReceipt: vi.fn().mockResolvedValue({ blockHash, blockNumber: 1n }),
    getBlock: vi.fn().mockResolvedValue({ number: 1n }),
    request: vi.fn().mockResolvedValue(receipt),
  };
  await expect(receiptFor(client as unknown as AtlanticConnection["publicClient"], uppercase)).resolves.toEqual(receipt);
  expect(client.request).toHaveBeenCalledWith({ method: "eth_getTransactionReceipt", params: [transactionHash] });
});

it.each(["visible", "resent", "already included"])("recovers a lost deployment response from %s signed bytes", async (outcome) => {
  const { completeDeploymentStep, pendingDeploymentPath } = await import("../scripts/deployment-step");
  const owner = privateKeyToAccount(generatePrivateKey());
  const path = join(directory, "atlantic.json");
  const payment = { to: SPONSOR_REGISTRY, value: 1n, data: "0x" } as const;
  const raw = await owner.signTransaction({ ...payment, chainId: ATLANTIC_CHAIN_ID, nonce: 0,
    type: "eip1559", gas: 21_000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 0n });
  const hash = keccak256(raw);
  const history = {
    hash, blockHash, blockNumber: "0x1", to: payment.to, from: owner.address, input: payment.data, value: "0x1",
  };
  const receipt = { ...history, status: "0x1", transactionHash: hash };
  let accepted = false;
  const request = vi.fn(async ({ method, params }: { method: string; params?: unknown[] }) => {
    if (method === "eth_getTransactionByHash") return accepted && (outcome === "visible" || redispatched) ? history : null;
    if (method === "eth_getTransactionReceipt") return redispatched || (accepted && outcome === "visible") ? receipt : null;
    expect(method).toBe("eth_sendRawTransaction");
    expect(params).toEqual([raw]);
    expect(readFileSync(pendingDeploymentPath(path, "vaultLock"), "utf8").trim()).toBe(raw);
    if (accepted) {
      redispatched = true;
      if (outcome === "already included") throw new Error("Transaction already recorded");
      return hash;
    }
    accepted = true;
    throw new Error("Lost RPC response");
  });
  let redispatched = false;
  const client = {
    request, waitForTransactionReceipt: vi.fn().mockResolvedValue({ blockHash, blockNumber: 1n }),
    getBlock: vi.fn().mockResolvedValue({ number: 1n, hash: blockHash }),
  } as unknown as AtlanticConnection["publicClient"];
  const step = {
    client, path, name: "vaultLock", owner: owner.address, intent: payment,
    sign: vi.fn().mockResolvedValue(raw), record: vi.fn(),
  };

  await expect(completeDeploymentStep(step)).rejects.toThrow("Lost RPC response");
  await expect(completeDeploymentStep({ ...step, intent: { ...payment, value: 2n } })).rejects.toThrow("does not match");
  await expect(completeDeploymentStep(step)).resolves.toEqual(receipt);
  expect(step.sign).toHaveBeenCalledOnce();
  expect(step.record).toHaveBeenCalledExactlyOnceWith(hash, receipt);
  expect(request.mock.calls.filter(([call]) => call.method === "eth_sendRawTransaction")).toHaveLength(outcome === "visible" ? 1 : 2);
  expect(existsSync(pendingDeploymentPath(path, "vaultLock"))).toBe(false);
});
