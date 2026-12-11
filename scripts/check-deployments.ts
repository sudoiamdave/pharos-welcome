import { readFileSync } from "node:fs";
import {
  createPublicClient, encodeDeployData, hexToBytes, bytesToHex, http, keccak256,
  type Abi, type Hex,
} from "viem";
import { atlantic, ATLANTIC_CHAIN_ID, ATLANTIC_EXPLORER, ATLANTIC_RPC } from "../src/lib/network";
import { loadDeployment, requireThat, run, sameAddress, writeJson } from "./atlantic";

type ImmutableReferences = Record<string, { start: number; length: number }[]>;

function maskImmutables(code: Hex, references: ImmutableReferences = {}) {
  const bytes = hexToBytes(code);
  for (const locations of Object.values(references)) {
    for (const { start, length } of locations) {
      requireThat(start >= 0 && length > 0 && start + length <= bytes.length, "Invalid immutable bytecode offset");
      bytes.fill(0, start, start + length);
    }
  }
  return bytesToHex(bytes);
}

await run(async () => {
  const manifest = loadDeployment();
  requireThat(manifest, "Deploy the Atlantic contracts before checking their bytecode");
  const rpcUrl = process.env.ATLANTIC_RPC_URL || ATLANTIC_RPC;
  const client = createPublicClient({ chain: atlantic, transport: http(rpcUrl, { retryCount: 0, timeout: 15_000 }) });
  requireThat(await client.getChainId() === ATLANTIC_CHAIN_ID, "RPC must report Atlantic chain ID 688689");
  const finalized = await client.getBlock({ blockTag: "finalized" });
  const roles = [
    ["onboarding", "WelcomeOnboarding"],
    ["fixture", "BoundaryFixture"],
    ["sponsor", "WelcomeSponsor"],
    ...(manifest.playground ? [["playground", "SponsoredPlayground"] as const] : []),
  ] as const;
  const contracts = await Promise.all(roles.map(async ([role, name]) => {
    const address = manifest[role];
    const hash = manifest.transactions[role + "Deploy"];
    requireThat(address && hash, `Missing deployment for ${name}`);
    const artifact = JSON.parse(readFileSync(`out/${name}.sol/${name}.json`, "utf8")) as {
      abi: Abi;
      bytecode: { object: Hex };
      deployedBytecode: { object: Hex; immutableReferences?: ImmutableReferences };
    };
    const [tx, receipt] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })]);
    requireThat(receipt.status === "success" && receipt.blockNumber <= finalized.number &&
      sameAddress(receipt.contractAddress, address) && sameAddress(tx.from, manifest.owner) && tx.to === null,
      `Expected a finalized successful creation receipt from the manifest owner for ${name}`);
    const [block, runtime] = await Promise.all([
      client.getBlock({ blockNumber: receipt.blockNumber }),
      client.getCode({ address, blockNumber: receipt.blockNumber }),
    ]);
    requireThat(block.hash === receipt.blockHash && runtime && runtime !== "0x", `Canonical code missing for ${name}`);
    const args = role === "sponsor" ? manifest.constructorArguments.map((item, index) =>
      [5, 6, 8].includes(index) ? BigInt(item) : item) : role === "playground" ? [manifest.onboarding] : [];
    const expected = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode.object, args });
    requireThat(tx.input.toLowerCase() === expected.toLowerCase(), `Creation input does not match ${name} source build`);
    const references = artifact.deployedBytecode.immutableReferences;
    requireThat(maskImmutables(runtime, references) === maskImmutables(artifact.deployedBytecode.object, references),
      `Runtime bytecode does not match ${name} source build`);
    return {
      name, address, transactionHash: hash, blockNumber: receipt.blockNumber, blockHash: receipt.blockHash,
      feeWei: receipt.gasUsed * receipt.effectiveGasPrice,
      creationInputHash: keccak256(tx.input), deployedCodeHash: keccak256(runtime),
      transactionUrl: ATLANTIC_EXPLORER + "/tx/" + hash,
      addressUrl: ATLANTIC_EXPLORER + "/address/" + address,
    };
  }));
  const file = "evidence/atlantic-deployments.json";
  writeJson(file, { chainId: ATLANTIC_CHAIN_ID, finalizedBlock: finalized.number, contracts });
  for (const contract of contracts) console.log(`${contract.name} ${contract.address} verified against ${contract.transactionHash}`);
  console.log(file);
});
