import { closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  encodeDeployData, encodeFunctionData, formatEther, isAddress, isHex, keccak256, parseEther, toFunctionSelector, zeroAddress,
  type Abi, type Address, type Hash, type Hex,
} from "viem";
import { actionFunctions, playgroundAbi, registryAbi, sponsorAbi } from "../src/lib/contracts";
import { ATLANTIC_CHAIN_ID, SPONSOR_REGISTRY } from "../src/lib/network";
import {
  connectAtlantic, deploymentPath, loadDeployment, receiptFor, requireThat, required, run,
  sameAddress, signer, submitRaw, writeJson, type Deployment,
} from "./atlantic";

const rulesGas = 220_000n;
const defaultFeeCap = 1_000_000_000n;

function foundryArtifact(name: string) {
  let value: { abi?: Abi; bytecode?: { object?: Hex } };
  try {
    value = JSON.parse(readFileSync(`out/${name}.sol/${name}.json`, "utf8"));
  } catch {
    throw new Error("Run forge build before deploying contracts");
  }
  requireThat(Array.isArray(value.abi) && value.bytecode?.object && isHex(value.bytecode.object)
    && value.bytecode.object.length > 2, `Invalid Foundry artifact for ${name}`);
  return { abi: value.abi, bytecode: value.bytecode.object };
}

async function deployPlayground() {
  const manifest = loadDeployment();
  requireThat(manifest?.onboarding, "Deploy WelcomeOnboarding first");
  const { onboarding } = manifest;
  const owner = signer("ATLANTIC_OPERATOR_KEY");
  requireThat(sameAddress(owner.address, manifest.owner), "Use the existing Atlantic deployment owner");
  const { publicClient: client } = await connectAtlantic({ batch: true, timeout: 35_000 });
  const path = deploymentPath();
  const pendingPath = `${path}.playground-tx.lock`;
  const deployed = manifest.transactions.playgroundDeploy;
  if (deployed) {
    const receipt = await receiptFor(client, deployed);
    requireThat(receipt.status === "0x1" && sameAddress(receipt.contractAddress, manifest.playground), "Saved playground deployment does not match its receipt");
    console.log(`SponsoredPlayground ${manifest.playground}\nDeployment ${deployed}`);
    return;
  }

  const raw = existsSync(pendingPath) ? readFileSync(pendingPath, "utf8").trim() : await signPlaygroundDeployment(client, owner, onboarding);
  requireThat(isHex(raw, { strict: true }), "Invalid saved playground deployment transaction");
  if (!existsSync(pendingPath)) writeFileSync(pendingPath, raw, { flag: "wx", mode: 0o600 });
  const hash = keccak256(raw);
  console.log(`Playground deployment hash ${hash}`);
  if (!await client.request({ method: "eth_getTransactionByHash", params: [hash] })) await submitRaw(client, raw);
  const receipt = await receiptFor(client, hash);
  const playground = receipt.contractAddress;
  requireThat(receipt.status === "0x1" && playground && sameAddress(receipt.from, owner.address), "Playground creation did not succeed");
  const bound = await client.readContract({ address: playground, abi: playgroundAbi, functionName: "onboarding" });
  requireThat(sameAddress(bound, onboarding), "Playground is linked to a different registration contract");
  writeJson(path, { ...manifest, playground, transactions: { ...manifest.transactions, playgroundDeploy: hash } });
  unlinkSync(pendingPath);
  console.log(`SponsoredPlayground ${playground}\nManifest ${path}`);
}

async function signPlaygroundDeployment(
  client: Awaited<ReturnType<typeof connectAtlantic>>["publicClient"], owner: ReturnType<typeof signer>, onboarding: Address,
) {
  const [head, balance, nonce] = await Promise.all([
    client.getBlock({ blockTag: "latest" }), client.getBalance({ address: owner.address }),
    client.getTransactionCount({ address: owner.address, blockTag: "pending" }),
  ]);
  requireThat(head.baseFeePerGas && head.baseFeePerGas > 0n, "Atlantic did not report a base fee");
  const maxFeePerGas = head.baseFeePerGas * 2n;
  const data = encodeDeployData({ ...foundryArtifact("SponsoredPlayground"), args: [onboarding] });
  const estimate = await client.estimateGas({ account: owner.address, data, maxFeePerGas, maxPriorityFeePerGas: 0n });
  const gas = estimate + estimate / 5n;
  requireThat(balance >= gas * maxFeePerGas, "The owner needs PHRS to cover the deployment gas cap");
  return owner.signTransaction({ type: "eip1559", chainId: ATLANTIC_CHAIN_ID, data, gas, nonce, maxFeePerGas, maxPriorityFeePerGas: 0n });
}

async function deploy() {
  const [mode, ...extra] = process.argv.slice(2);
  requireThat(!extra.length && (mode === undefined || mode === "--contracts-only" || mode === "--configure-only" || mode === "--playground"),
    "Use deploy:atlantic with no arguments, --contracts-only, --configure-only or --playground");
  if (mode === "--playground") return deployPlayground();
  const contractsOnly = mode === "--contracts-only";
  const configureOnly = mode === "--configure-only";
  const fundVault = mode === undefined;
  const owner = signer("ATLANTIC_OPERATOR_KEY");
  const issuer = signer("VOUCHER_ISSUER_PRIVATE_KEY");
  const enroller = signer("DEMO_OPERATOR_PRIVATE_KEY");
  requireThat(new Set([owner.address, issuer.address, enroller.address].map((item) => item.toLowerCase())).size === 3,
    "Owner, voucher issuer and demo operator must use separate testnet accounts");

  const depositWei = fundVault ? parseEther(required("ATLANTIC_VAULT_FUND_PHRS")) : 0n;
  const registryFee = BigInt(process.env.ATLANTIC_FEE_CAP_WEI ?? defaultFeeCap);
  const nativeCaller = process.env.ATLANTIC_NATIVE_CALLER?.trim() || zeroAddress;
  requireThat(isAddress(nativeCaller), "ATLANTIC_NATIVE_CALLER must be a verified runtime caller address");
  requireThat((!fundVault || depositWei > 0n) && registryFee > 0n && registryFee < 1n << 64n,
    "Invalid vault funding or fee cap");

  const artifacts = {
    onboarding: foundryArtifact("WelcomeOnboarding"),
    sponsor: foundryArtifact("WelcomeSponsor"),
    fixture: foundryArtifact("BoundaryFixture"),
  };
  const { publicClient: client, wallet } = await connectAtlantic();
  const ownerClient = wallet(owner);
  const [latest, ownerWei, registryCode] = await Promise.all([
    client.getBlock({ blockTag: "latest" }), client.getBalance({ address: owner.address }),
    client.getCode({ address: SPONSOR_REGISTRY }),
  ]);

  requireThat(latest.baseFeePerGas != null && latest.baseFeePerGas > 0n && latest.baseFeePerGas <= registryFee,
    "Registry fee cap is below the current base fee");
  requireThat(registryCode && registryCode !== "0x", "Sponsor Registry code is unavailable");

  const previous = loadDeployment();
  if (configureOnly) {
    requireThat(previous?.sponsor && previous.onboarding && previous.fixture,
      "Deploy the Atlantic contracts before configuring the sponsor");
  }
  requireThat((previous?.transactions.vaultLock ? ownerWei : ownerWei - depositWei) > 0n,
    !fundVault ? "Owner needs PHRS for ordinary setup gas" :
      `Owner needs deployment gas and ${formatEther(depositWei)} PHRS for the registry vault`);
  if (previous) {
    requireThat(sameAddress(previous.owner, owner.address) && sameAddress(previous.issuer, issuer.address)
      && sameAddress(previous.enroller, enroller.address) && sameAddress(previous.nativeCaller, nativeCaller)
      && previous.sponsorshipFeeCapWei === registryFee.toString(),
      "Deployment settings differ from the saved manifest");
  }

  const globalBudgetWei = parseEther("1");
  const demoBudgetWei = parseEther("0.5");
  const demoAttemptLimit = 2;
  const demoWalletAllocationWei = BigInt(demoAttemptLimit) * rulesGas * registryFee;
  const manifest: Deployment = previous ?? {
    chainId: ATLANTIC_CHAIN_ID,
    registry: SPONSOR_REGISTRY,
    owner: owner.address,
    issuer: issuer.address,
    enroller: enroller.address,
    nativeCaller,
    sponsorshipFeeCapWei: registryFee.toString(),
    constructorArguments: [owner.address, issuer.address, enroller.address, SPONSOR_REGISTRY, nativeCaller,
      globalBudgetWei.toString(), demoBudgetWei.toString(), demoAttemptLimit, demoWalletAllocationWei.toString()],
    transactions: {},
  };
  const path = deploymentPath();
  const save = () => writeJson(path, manifest);
  const sponsorArgs = [owner.address, issuer.address, enroller.address, SPONSOR_REGISTRY, nativeCaller,
    globalBudgetWei, demoBudgetWei, demoAttemptLimit, demoWalletAllocationWei] as const;
  const deployRoles = ["onboarding", "fixture", "sponsor"] as const;
  const fee = { maxFeePerGas: latest.baseFeePerGas * 2n, maxPriorityFeePerGas: 0n };
  const deploymentGas = new Map<typeof deployRoles[number], bigint>();
  for (const role of deployRoles) {
    if (manifest.transactions[`${role}Deploy`]) continue;
    const data = encodeDeployData({ ...artifacts[role], args: role === "sponsor" ? sponsorArgs : [] });
    const estimate = await client.estimateGas({ account: owner.address, data, ...fee });
    deploymentGas.set(role, estimate + estimate / 5n);
  }
  const deploymentFeeCap = [...deploymentGas.values()].reduce((total, gas) => total + gas * fee.maxFeePerGas, 0n);
  const plannedDeposit = manifest.transactions.vaultLock ? 0n : depositWei;
  requireThat(ownerWei > deploymentFeeCap + plannedDeposit,
    `Owner balance cannot cover the deployment fee cap (${formatEther(deploymentFeeCap)} PHRS) and planned deposit`);
  console.log(`Contract deployment fee bound ${formatEther(deploymentFeeCap)} PHRS`);

  async function step(name: string, send: () => Promise<Hash>) {
    const hash = manifest.transactions[name] ?? await send();
    manifest.transactions[name] = hash;
    save();
    const receipt = await receiptFor(client, hash);
    requireThat(receipt.status === "0x1", `Deployment step ${name} reverted at ${hash}`);
    console.log(`${name} ${hash}`);
    return receipt;
  }

  async function deployContract(role: keyof typeof artifacts, args?: readonly unknown[]) {
    const receipt = await step(`${role}Deploy`, () => ownerClient.deployContract({
      ...artifacts[role], args, gas: deploymentGas.get(role), ...fee,
    }));
    requireThat(receipt.contractAddress && isAddress(receipt.contractAddress), `Missing ${role} contract address`);
    manifest[role] = receipt.contractAddress;
    if (role === "sponsor") manifest.deployedAt = BigInt(receipt.blockNumber).toString();
    save();
    return receipt.contractAddress;
  }

  const onboarding = manifest.onboarding ?? await deployContract("onboarding");
  const fixture = manifest.fixture ?? await deployContract("fixture");
  const sponsor = manifest.sponsor ?? await deployContract("sponsor", sponsorArgs);
  if (contractsOnly) {
    console.log(`Sponsor ${sponsor}\nOnboarding ${onboarding}\nFixture ${fixture}\nManifest ${path}`);
    return;
  }
  const rule = (target: Address, selector: Hex) => encodeFunctionData({
    abi: sponsorAbi, functionName: "setRule", args: [target, selector, rulesGas, registryFee, true],
  });
  const setup = {
    registerRule: rule(onboarding, actionFunctions.register.selector),
    badgeRule: rule(onboarding, actionFunctions.claimBadge.selector),
    fixtureRule: rule(fixture, toFunctionSelector("record(uint256)")),
    feeCap: encodeFunctionData({ abi: sponsorAbi, functionName: "setRegistryGasPrice", args: [registryFee] }),
  };
  const quoted = await Promise.all(Object.entries(setup).map(async ([name, data]) => {
    const estimate = manifest.transactions[name] ? 0n :
      await client.estimateGas({ account: owner.address, to: sponsor, data, ...fee });
    return { name, data, gas: estimate + estimate / 5n };
  }));
  const setupFeeCap = quoted.reduce((total, { gas }) => total + gas * fee.maxFeePerGas, 0n);
  requireThat(await client.getBalance({ address: owner.address }) > setupFeeCap + plannedDeposit,
    `Owner balance cannot cover the configuration fee cap (${formatEther(setupFeeCap)} PHRS) and planned deposit`);
  console.log(`Contract configuration fee bound ${formatEther(setupFeeCap)} PHRS`);
  for (const { name, data, gas } of quoted) {
    await step(name, () => ownerClient.sendTransaction({ to: sponsor, data, gas, ...fee }));
  }
  if (configureOnly) {
    console.log(`Sponsor policy configured for ${sponsor}\nManifest ${path}`);
    return;
  }
  await step("vaultLock", () => ownerClient.writeContract({
    address: SPONSOR_REGISTRY, abi: registryAbi, functionName: "lockFor", args: [sponsor], value: depositWei,
  }));
  const locked = await client.readContract({
    address: SPONSOR_REGISTRY, abi: registryAbi, functionName: "lockedBalanceOf", args: [sponsor],
  });
  requireThat(locked > 0n, "Registry vault did not retain funding");
  console.log(`Sponsor ${sponsor}\nOnboarding ${onboarding}\nFixture ${fixture}\nLocked ${formatEther(locked)} PHRS\nManifest ${path}`);
}

await run(async () => {
  const path = deploymentPath();
  mkdirSync(dirname(path), { recursive: true });
  const lock = `${path}.lock`;
  let handle: number;
  try {
    handle = openSync(lock, "wx");
  } catch {
    throw new Error(`Deployment is locked. Check for an active deployment before clearing ${lock}`);
  }
  try {
    await deploy();
  } finally {
    closeSync(handle);
    unlinkSync(lock);
  }
});
