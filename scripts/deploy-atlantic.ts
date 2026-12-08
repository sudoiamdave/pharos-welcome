import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import {
  encodeDeployData, formatEther, isAddress, isHex, parseEther, toFunctionSelector, zeroAddress,
  type Abi, type Address, type Hash, type Hex,
} from "viem";
import { actionFunctions, registryAbi, sponsorAbi } from "../src/lib/contracts";
import { ATLANTIC_CHAIN_ID, SPONSOR_REGISTRY } from "../src/lib/network";
import {
  connectAtlantic, deploymentPath, loadDeployment, receiptFor, requireThat, required, run,
  sameAddress, signer, writeJson, type Deployment,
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

async function deploy() {
  const command = process.argv.slice(2);
  requireThat(command.length === 0 || (command.length === 1 && command[0] === "--contracts-only"),
    "Use deploy:atlantic with no arguments or with --contracts-only");
  const contractsOnly = command[0] === "--contracts-only";
  const owner = signer("ATLANTIC_OPERATOR_KEY");
  const issuer = signer("VOUCHER_ISSUER_PRIVATE_KEY");
  const enroller = signer("DEMO_OPERATOR_PRIVATE_KEY");
  requireThat(new Set([owner.address, issuer.address, enroller.address].map((item) => item.toLowerCase())).size === 3,
    "Owner, voucher issuer and demo operator must use separate testnet accounts");

  const depositWei = contractsOnly ? 0n : parseEther(required("ATLANTIC_VAULT_FUND_PHRS"));
  const registryFee = BigInt(process.env.ATLANTIC_FEE_CAP_WEI ?? defaultFeeCap);
  const nativeCaller = process.env.ATLANTIC_NATIVE_CALLER?.trim() || zeroAddress;
  requireThat(isAddress(nativeCaller), "ATLANTIC_NATIVE_CALLER must be a verified runtime caller address");
  requireThat((contractsOnly || depositWei > 0n) && registryFee > 0n && registryFee < 1n << 64n,
    "Invalid vault funding or fee cap");

  const artifacts = {
    onboarding: foundryArtifact("WelcomeOnboarding"),
    sponsor: foundryArtifact("WelcomeSponsor"),
    fixture: foundryArtifact("BoundaryFixture"),
  };
  const { publicClient: client, wallet } = await connectAtlantic({ allowPublic: contractsOnly });
  const ownerClient = wallet(owner);
  const [latest, ownerWei, registryCode] = await Promise.all([
    client.getBlock({ blockTag: "latest" }), client.getBalance({ address: owner.address }),
    client.getCode({ address: SPONSOR_REGISTRY }),
  ]);

  requireThat(latest.baseFeePerGas != null && latest.baseFeePerGas > 0n && latest.baseFeePerGas <= registryFee,
    "Registry fee cap is below the current base fee");
  requireThat(registryCode && registryCode !== "0x", "Sponsor Registry code is unavailable");

  const previous = loadDeployment();
  requireThat((previous?.transactions.vaultLock ? ownerWei : ownerWei - depositWei) > 0n,
    contractsOnly ? "Owner needs PHRS for contract deployment gas" :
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
  const rule = (target: Address, selector: Hex) => ownerClient.writeContract({
    address: sponsor, abi: sponsorAbi, functionName: "setRule", args: [target, selector, rulesGas, registryFee, true],
  });
  await step("registerRule", () => rule(onboarding, actionFunctions.register.selector));
  await step("badgeRule", () => rule(onboarding, actionFunctions.claimBadge.selector));
  await step("fixtureRule", () => rule(fixture, toFunctionSelector("record(uint256)")));
  await step("feeCap", () => ownerClient.writeContract({
    address: sponsor, abi: sponsorAbi, functionName: "setRegistryGasPrice", args: [registryFee],
  }));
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
