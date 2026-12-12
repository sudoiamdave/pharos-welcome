import { closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import {
  encodeDeployData, encodeFunctionData, formatEther, isAddress, isHex, parseEther, toFunctionSelector, zeroAddress,
  type Abi, type Address, type Hash, type Hex,
} from "viem";
import { actionFunctions, onboardingAbi, playgroundAbi, registryAbi, sponsorAbi } from "../src/lib/contracts";
import { ATLANTIC_CHAIN_ID, SPONSOR_REGISTRY } from "../src/lib/network";
import {
  artifactPath, connectAtlantic, deploymentPath, loadDeployment, receiptFor, requireThat, required, run,
  sameAddress, signOrdinaryTransaction, signer, writeJson, type Deployment, type TransactionIntent,
} from "./atlantic";
import { completeDeploymentStep, pendingDeploymentPath } from "./deployment-step";

const rulesGas = 220_000n;
const defaultFeeCap = 1_000_000_000n;

function foundryArtifact(name: string) {
  let value: { abi?: Abi; bytecode?: { object?: Hex } };
  try {
    value = JSON.parse(readFileSync(artifactPath(name), "utf8"));
  } catch {
    throw new Error("Run forge build before deploying contracts");
  }
  requireThat(Array.isArray(value.abi) && value.bytecode?.object && isHex(value.bytecode.object)
    && value.bytecode.object.length > 2, `Invalid Foundry artifact for ${name}`);
  return { abi: value.abi, bytecode: value.bytecode.object };
}

type Receipt = Awaited<ReturnType<typeof receiptFor>>;

function recordStep(path: string, manifest: Deployment, name: string, hash: Hash, receipt: Receipt, fields?: Partial<Deployment>) {
  if (receipt.status === "0x1") {
    if (manifest.transactions[name] === hash && !fields) return manifest;
    const next = { ...manifest, ...fields, transactions: { ...manifest.transactions, [name]: hash } };
    writeJson(path, next);
    return next;
  }
  const previous = manifest.failedTransactions?.[name] ?? [];
  const next = {
    ...manifest,
    transactions: Object.fromEntries(Object.entries(manifest.transactions).filter(([key]) => key !== name)),
    failedTransactions: { ...manifest.failedTransactions, [name]: [...new Set([...previous, hash])] },
  };
  writeJson(path, next);
  return next;
}

async function deployPlayground(force = false) {
  const manifest = loadDeployment();
  requireThat(manifest?.onboarding, "Deploy WelcomeOnboarding first");
  const { onboarding } = manifest;
  const owner = signer("ATLANTIC_OPERATOR_KEY");
  requireThat(sameAddress(owner.address, manifest.owner), "Use the existing Atlantic deployment owner");
  const { publicClient: client } = await connectAtlantic({ batch: true, timeout: 35_000 });
  const path = deploymentPath();
  const deployed = force ? undefined : manifest.transactions.playgroundDeploy;
  if (!force && deployed && manifest.playground) {
    const receipt = await receiptFor(client, deployed);
    requireThat(receipt.status === "0x1" && sameAddress(receipt.from, owner.address)
      && sameAddress(receipt.contractAddress, manifest.playground), "Saved playground deployment does not match its receipt");
    const bound = await client.readContract({ address: manifest.playground, abi: playgroundAbi, functionName: "onboarding" });
    requireThat(sameAddress(bound, onboarding), "Playground is linked to a different registration contract");
    console.log(`SponsoredPlayground ${manifest.playground}\nDeployment ${deployed}`);
    return;
  }

  const targetCode = await client.getCode({ address: onboarding });
  requireThat(targetCode && targetCode !== "0x", "WelcomeOnboarding code is unavailable");
  await client.readContract({ address: onboarding, abi: onboardingAbi, functionName: "registered", args: [owner.address] });
  const intent = { data: encodeDeployData({ ...foundryArtifact("SponsoredPlayground"), args: [onboarding] }) };
  const receipt = await completeDeploymentStep({
    client, path, name: "playgroundDeploy", owner: owner.address, intent, saved: deployed, restart: force,
    sign: () => signOrdinaryTransaction(client, owner, intent),
    record: async (hash, result) => {
      const playground = result.contractAddress;
      if (result.status === "0x1") {
        requireThat(playground, "Playground creation did not return a contract address");
        const bound = await client.readContract({ address: playground, abi: playgroundAbi,
          functionName: "onboarding", blockNumber: BigInt(result.blockNumber) });
        requireThat(sameAddress(bound, onboarding), "Playground is linked to a different registration contract");
      }
      recordStep(path, manifest, "playgroundDeploy", hash, result, playground ? { playground } : undefined);
    },
  });
  console.log(`SponsoredPlayground ${receipt.contractAddress}\nManifest ${path}`);
}

async function deploy() {
  const [mode, ...extra] = process.argv.slice(2);
  const forcePlayground = mode === "--playground" && extra.length === 1 && extra[0] === "--force";
  requireThat(forcePlayground || (!extra.length && (mode === undefined || mode === "--contracts-only" || mode === "--configure-only" || mode === "--playground")),
    "Use deploy:atlantic with no arguments, --contracts-only, --configure-only, --playground or --playground --force");
  if (mode === "--playground") return deployPlayground(forcePlayground);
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
  const { publicClient: client } = await connectAtlantic();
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
  let manifest: Deployment = previous ?? {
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
  if (!previous) writeJson(path, manifest);
  const sponsorArgs = manifest.constructorArguments.map((value, index) => [5, 6, 8].includes(index) ? BigInt(value) : value);
  const deployRoles = ["onboarding", "fixture", "sponsor"] as const;
  const fee = { maxFeePerGas: latest.baseFeePerGas * 2n, maxPriorityFeePerGas: 0n };
  const hasSavedStep = (name: string) => manifest.transactions[name] || existsSync(pendingDeploymentPath(path, name));
  const lockIntent = (sponsor: Address): TransactionIntent => ({ to: SPONSOR_REGISTRY, value: depositWei,
    data: encodeFunctionData({ abi: registryAbi, functionName: "lockFor", args: [sponsor] }) });

  function step(name: string, intent: TransactionIntent, gas?: bigint, fields?: (receipt: Receipt) => Partial<Deployment>) {
    return completeDeploymentStep({
      client, path, name, owner: owner.address, intent, saved: manifest.transactions[name],
      sign: () => signOrdinaryTransaction(client, owner, intent, { ...fee, gas }),
      record: (hash, receipt) => {
        manifest = recordStep(path, manifest, name, hash, receipt, receipt.status === "0x1" ? fields?.(receipt) : undefined);
      },
    });
  }

  const recoveringVault = fundVault && hasSavedStep("vaultLock");
  if (recoveringVault) {
    requireThat(manifest.sponsor, "The saved vault deposit has no sponsor in the deployment manifest");
    await step("vaultLock", lockIntent(manifest.sponsor));
  }
  const plannedDeposit = recoveringVault ? 0n : depositWei;
  const deploymentQuotes = new Map<typeof deployRoles[number], { data: Hex; gas?: bigint }>();
  for (const role of deployRoles) {
    if (manifest[role]) continue;
    const data = encodeDeployData({ ...artifacts[role], args: role === "sponsor" ? sponsorArgs : [] });
    const estimate = hasSavedStep(`${role}Deploy`) ? undefined : await client.estimateGas({ account: owner.address, data, ...fee });
    deploymentQuotes.set(role, { data, gas: estimate === undefined ? undefined : estimate + estimate / 5n });
  }
  const deploymentFeeCap = [...deploymentQuotes.values()].reduce((total, { gas }) => total + (gas ?? 0n) * fee.maxFeePerGas, 0n);
  requireThat(ownerWei >= deploymentFeeCap + plannedDeposit,
    `Owner balance cannot cover the deployment fee cap (${formatEther(deploymentFeeCap)} PHRS) and planned deposit`);
  console.log(`Contract deployment fee bound ${formatEther(deploymentFeeCap)} PHRS`);

  for (const [role, { data, gas }] of deploymentQuotes) {
    await step(`${role}Deploy`, { data }, gas, (receipt) => {
      requireThat(receipt.contractAddress && isAddress(receipt.contractAddress), `Missing ${role} contract address`);
      return { [role]: receipt.contractAddress, ...(role === "sponsor" ? { deployedAt: BigInt(receipt.blockNumber).toString() } : {}) };
    });
  }
  const { onboarding, fixture, sponsor } = manifest;
  requireThat(onboarding && fixture && sponsor, "Deployment contract addresses are incomplete");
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
    const estimate = hasSavedStep(name) ? 0n :
      await client.estimateGas({ account: owner.address, to: sponsor, data, ...fee });
    return { name, data, gas: estimate + estimate / 5n };
  }));
  const setupFeeCap = quoted.reduce((total, { gas }) => total + gas * fee.maxFeePerGas, 0n);
  requireThat(await client.getBalance({ address: owner.address }) >= setupFeeCap + plannedDeposit,
    `Owner balance cannot cover the configuration fee cap (${formatEther(setupFeeCap)} PHRS) and planned deposit`);
  console.log(`Contract configuration fee bound ${formatEther(setupFeeCap)} PHRS`);
  for (const { name, data, gas } of quoted) {
    await step(name, { to: sponsor, data }, gas);
  }
  if (configureOnly) {
    console.log(`Sponsor policy configured for ${sponsor}\nManifest ${path}`);
    return;
  }
  if (!recoveringVault) await step("vaultLock", lockIntent(sponsor));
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
