import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  decodeEventLog, decodeFunctionData, encodeFunctionData, isHash, keccak256, padHex, parseEther, toEventSelector, zeroAddress,
  type Address, type Hash, type Hex,
} from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { fixtureAbi, onboardingAbi, playgroundAbi, playgroundCall, registryAbi, sponsorAbi } from "../src/lib/contracts";
import { nativeSigningHash, NATIVE_TRANSACTION_TYPE, signSponsoredTransaction, type NativeFields } from "../src/lib/native";
import { ATLANTIC_CHAIN_ID, ATLANTIC_EXPLORER, SPONSOR_REGISTRY } from "../src/lib/network";
import { issueVoucher, paymentContext } from "../src/lib/voucher";
import {
  accountExists, completedDeployment, connectAtlantic, deploymentPath, evidencePath, loadDeployment, quantity, rawTransaction, receiptFor,
  requireThat, run, sameAddress, sanitizedError, signOrdinaryTransaction, signer, submitRaw, writeJson,
  type AtlanticConnection, type CompletedDeployment, type TransactionIntent,
} from "./atlantic";
import { reconcileIsolatedFee } from "./atlantic-evidence";

const faucetSponsor = "0x0873e89858d3b08da1b7bd63a8846a12ffdb1356";
// This Atlantic FaucetSponsor log indexes the sender in its first argument.
const faucetApprovalTopic = "0x7aeb3a6fc5527c1e9210b99d13a68b8456610b8d2d24aa64cf8ae060a911f372";
const approvedTopic = toEventSelector("SponsorshipApproved(address,uint64,address,bytes4,uint256,address)");
const registeredTopic = toEventSelector("Registered(address)");
const transferGas = 21_000n;
const grantWei = parseEther("0.01");
const diagnosticWei = parseEther("0.001");

function startEvidence(kind: string, initial: Record<string, unknown>) {
  const path = existsSync(evidencePath(kind)) ? evidencePath(`${kind}-${randomUUID()}`) : evidencePath(kind);
  let evidence: Record<string, unknown> = { ...initial, status: "in-progress" };
  let submissionHashes: Record<string, Hash> = {};
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(evidence, null, 2)}\n`, { flag: "wx", flush: true });
  const save = (details: Record<string, unknown>) => {
    evidence = { ...evidence, ...details };
    writeJson(path, evidence);
  };
  const recording = (name: string) => (hash: Hash) => {
    submissionHashes = { ...submissionHashes, [name]: hash };
    save({ submissionHashes });
  };
  console.log(`Evidence ${path}`);
  return { path, save, recording };
}

function explorer(hash: Hash) {
  return `${ATLANTIC_EXPLORER}/tx/${hash}`;
}

async function latestPrice(client: AtlanticConnection["publicClient"]) {
  const head = await client.getBlock({ blockTag: "latest" });
  requireThat(head.baseFeePerGas != null && head.baseFeePerGas > 0n, "Atlantic base fee is unavailable");
  return { fee: head.baseFeePerGas, timestamp: head.timestamp };
}

async function quotas(client: AtlanticConnection["publicClient"], sponsor: Address, address: Address, blockNumber?: bigint) {
  const [limit, used, allocationWei, reservedWei, enabled] = await client.readContract({
    address: sponsor, abi: sponsorAbi, functionName: "quotas", args: [address], blockNumber,
  });
  return { limit, used, allocationWei, reservedWei, enabled };
}

type Quota = Awaited<ReturnType<typeof quotas>>;

function unchanged(left: Quota, right: Quota) {
  return left.limit === right.limit && left.used === right.used && left.allocationWei === right.allocationWei
    && left.reservedWei === right.reservedWei && left.enabled === right.enabled;
}

function vault(client: AtlanticConnection["publicClient"], payer: Address, blockNumber?: bigint) {
  return client.readContract({
    address: SPONSOR_REGISTRY, abi: registryAbi, functionName: "lockedBalanceOf", args: [payer], blockNumber,
  });
}

async function isolateReceipt(
  client: AtlanticConnection["publicClient"], payer: Address, hash: Hash,
  matchedApproval?: { nonce: bigint; target: Address },
) {
  const receipt = await receiptFor(client, hash);
  const transaction = await rawTransaction(client, hash);
  const after = BigInt(receipt.blockNumber);
  const before = after - 1n;
  requireThat(BigInt(transaction.value) === 0n && transaction.hash.toLowerCase() === hash.toLowerCase()
    && transaction.blockHash === receipt.blockHash
    && sameAddress(transaction.from, receipt.from), "Expected the evidence receipt for this zero-value transaction");
  const [senderBefore, senderAfter, vaultBefore, vaultAfter, block, registryLogs] = await Promise.all([
    client.getBalance({ address: transaction.from, blockNumber: before }),
    client.getBalance({ address: transaction.from, blockNumber: after }),
    vault(client, payer, before), vault(client, payer, after),
    client.request({ method: "eth_getBlockByNumber", params: [receipt.blockNumber, true] }),
    client.getLogs({ address: SPONSOR_REGISTRY, fromBlock: after, toBlock: after }),
  ]);
  requireThat(block?.hash === receipt.blockHash, "Evidence requires the canonical block");
  const approvals = receipt.logs.filter((log) => sameAddress(log.address, payer) && (sameAddress(payer, faucetSponsor)
    ? log.topics[0] === faucetApprovalTopic && sameAddress(log.topics[1], padHex(transaction.from, { size: 32 }))
    : log.topics[0] === approvedTopic));
  const decoded = approvals[0]?.topics[0] === approvedTopic
    ? decodeEventLog({ abi: sponsorAbi, eventName: "SponsorshipApproved", data: approvals[0].data, topics: approvals[0].topics }).args
    : undefined;
  if (matchedApproval && approvals.length > 0) {
    requireThat(approvals.length === 1 && decoded && sameAddress(decoded.sender, transaction.from)
      && decoded.nonce === matchedApproval.nonce && sameAddress(decoded.target, matchedApproval.target),
      "Sponsor authorization log does not match the signed call");
  }
  const native = transaction.type === NATIVE_TRANSACTION_TYPE;
  requireThat(!native || (receipt.type as Hex) === NATIVE_TRANSACTION_TYPE,
    "RPC must preserve the native transaction type in the receipt");
  requireThat(!native || sameAddress(transaction.payer, payer), "RPC must expose the type-0x53 transaction payer");
  requireThat(!native || !receipt.payer || sameAddress(receipt.payer, payer), "Receipt payer differs from the transaction payer");
  const neighbors = block.transactions.filter((item) => {
    requireThat(typeof item !== "string", "RPC must return transactions for historical blocks");
    const other = item as typeof item & { payer?: Address };
    return other.hash !== hash && (sameAddress(other.payer, payer) || sameAddress(other.from, transaction.from)
      || sameAddress(other.to, transaction.from) || sameAddress(other.from, payer) || sameAddress(other.to, payer));
  });
  requireThat(neighbors.length === 0, "Evidence block contains other activity from the sponsor or this sender");

  const fee = reconcileIsolatedFee({
    native, approved: approvals.length > 0, gasUsed: BigInt(receipt.gasUsed),
    gasPrice: BigInt(receipt.effectiveGasPrice), senderBefore, senderAfter, vaultBefore, vaultAfter,
    registryLogCount: registryLogs.length,
  });
  return {
    hash, explorer: explorer(hash), receipt,
    transaction: {
      type: transaction.type, from: transaction.from, to: transaction.to, input: transaction.input,
      payer: transaction.payer, nonce: transaction.nonce, value: transaction.value, blockHash: transaction.blockHash, hash: transaction.hash,
    },
    block: { number: after, previousNumber: before, hash: block.hash, index: receipt.transactionIndex },
    senderBefore, senderAfter,
    settlement: { registry: SPONSOR_REGISTRY, payer, vaultBefore, vaultAfter, debitWei: vaultBefore - vaultAfter, registryLogs },
    approvals, authorization: decoded, ...fee,
  };
}

async function activationTransfer(client: AtlanticConnection["publicClient"], sender: PrivateKeyAccount,
  payment: { to: Address; value: bigint; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint },
  onSubmitting?: (hash: Hash) => void,
) {
  const nonce = await client.getTransactionCount({ address: sender.address, blockTag: "pending" });
  const raw = await sender.signTransaction({ ...payment, chainId: ATLANTIC_CHAIN_ID, nonce, gas: transferGas, type: "eip1559" });
  return submitRaw(client, raw, onSubmitting);
}

async function activateAndSweep(connection: AtlanticConnection, funder: PrivateKeyAccount, wallet: PrivateKeyAccount,
  grant = grantWei, onSubmitting?: (step: "fundingHash" | "sweepHash", hash: Hash) => void,
) {
  const client = connection.publicClient;
  const [exists, balance, code, available, price] = await Promise.all([
    accountExists(client, wallet.address),
    client.getBalance({ address: wallet.address }),
    client.getCode({ address: funder.address }),
    client.getBalance({ address: funder.address, blockTag: "pending" }),
    latestPrice(client),
  ]);
  requireThat(!exists && balance === 0n, "Fresh activation requires a wallet that does not yet exist on Atlantic");
  requireThat(code == null || code === "0x", "The activation funder must be an EOA");
  const fundingFee = transferGas * price.fee;
  requireThat(grant > fundingFee && available >= grant + fundingFee, "The funder cannot cover the activation grant and gas");
  const fundingHash = await activationTransfer(client, funder, {
    to: wallet.address, value: grant, maxFeePerGas: price.fee, maxPriorityFeePerGas: 0n,
  }, (hash) => onSubmitting?.("fundingHash", hash));
  const fundingReceipt = await receiptFor(client, fundingHash);
  requireThat(fundingReceipt.status === "0x1", "Activation funding reverted");
  const [funded, active, quote] = await Promise.all([
    client.getBalance({ address: wallet.address }),
    accountExists(client, wallet.address),
    latestPrice(client),
  ]);
  requireThat(active && funded === grant && funded > transferGas * quote.fee, "Activation grant or fee changed");
  const sweepHash = await activationTransfer(client, wallet, {
    to: funder.address, value: funded - transferGas * quote.fee,
    maxFeePerGas: quote.fee, maxPriorityFeePerGas: quote.fee,
  }, (hash) => onSubmitting?.("sweepHash", hash));
  const sweepReceipt = await receiptFor(client, sweepHash);
  const atSweep = BigInt(sweepReceipt.blockNumber);
  const [remaining, existsAtSweep] = await Promise.all([
    client.getBalance({ address: wallet.address, blockNumber: atSweep }),
    accountExists(client, wallet.address, sweepReceipt.blockNumber),
  ]);
  requireThat(sweepReceipt.status === "0x1" && BigInt(sweepReceipt.gasUsed) === transferGas
    && remaining === 0n && existsAtSweep, "Activation sweep did not leave an active zero-PHRS account");
  return {
    wallet: wallet.address, initiallyActive: exists, initialBalanceWei: balance,
    fundingHash, fundingExplorer: explorer(fundingHash), fundingReceipt,
    sweepHash, sweepExplorer: explorer(sweepHash), sweepReceipt,
    activationFeeWei: BigInt(sweepReceipt.effectiveGasPrice) * transferGas,
    activeAfterSweep: existsAtSweep, balanceAfterSweepWei: remaining,
  };
}

function assertRegistrationEvent(receipt: Awaited<ReturnType<typeof receiptFor>>, wallet: Address, target: Address) {
  const log = receipt.logs.find((item) => sameAddress(item.address, target) && item.topics[0] === registeredTopic);
  requireThat(log, "Registration event missing from successful onboarding");
  const { args } = decodeEventLog({ abi: onboardingAbi, eventName: "Registered", data: log.data, topics: log.topics });
  requireThat(sameAddress(args.wallet, wallet), "Registration event does not identify the original sender");
}

async function broadcastOrdinary(client: AtlanticConnection["publicClient"], sender: PrivateKeyAccount,
  payment: TransactionIntent, onSubmitting: (hash: Hash) => void) {
  const raw = await signOrdinaryTransaction(client, sender, payment);
  return submitRaw(client, raw, onSubmitting);
}

async function grantQuota(client: AtlanticConnection["publicClient"], deployment: CompletedDeployment,
  owner: PrivateKeyAccount, wallet: Address, onSubmitting: (hash: Hash) => void) {
  const quota = await quotas(client, deployment.sponsor, wallet);
  if (quota.limit > 0) {
    requireThat(quota.enabled && quota.limit > quota.used, "Evidence wallet must have an available quota");
    return;
  }
  const budget = await client.readContract({
    address: deployment.sponsor, abi: sponsorAbi, functionName: "demoWalletBudgetWei",
  });
  const data = encodeFunctionData({ abi: sponsorAbi, functionName: "grantQuota", args: [wallet, 2, budget] });
  const hash = await broadcastOrdinary(client, owner, { to: deployment.sponsor, data }, onSubmitting);
  requireThat((await receiptFor(client, hash)).status === "0x1", `Quota grant reverted at ${hash}`);
}

async function prepareFields(
  client: AtlanticConnection["publicClient"], deployment: CompletedDeployment, issuer: PrivateKeyAccount,
  sender: Address, target: Address, data: Hex,
) {
  const selector = data.slice(0, 10) as Hex;
  const [nonce, quote, rule, registryCap] = await Promise.all([
    client.getTransactionCount({ address: sender, blockTag: "pending" }),
    latestPrice(client),
    client.readContract({ address: deployment.sponsor, abi: sponsorAbi, functionName: "rules", args: [target, selector] }),
    client.readContract({ address: SPONSOR_REGISTRY, abi: registryAbi, functionName: "maxGasPriceOf", args: [deployment.sponsor] }),
  ]);
  requireThat(rule[2] && rule[0] > 0n && quote.fee <= rule[1] && quote.fee <= registryCap,
    "Evidence target has no usable rule at the current base fee");
  const fields: NativeFields = {
    chainId: ATLANTIC_CHAIN_ID, nonce: BigInt(nonce), maxFeePerGas: quote.fee,
    maxPriorityFeePerGas: 0n, gasLimit: rule[0], to: target, value: 0n, data,
    payer: deployment.sponsor, payerData: "0x",
  };
  return { ...fields, payerData: await issueVoucher(fields, sender, quote.timestamp + 180n, issuer) };
}

function parsedPreInclusionRejection(error: unknown) {
  let cause = error;
  for (let depth = 0; depth < 8 && cause instanceof Error; depth++) {
    const code = "code" in cause ? cause.code : undefined;
    const message = sanitizedError(cause);
    if (typeof code === "number" && code !== -32601 && code !== -32005
      && /invalid (?:transaction|sender|payer|sponsor)|willpay|intrinsic gas|sponsor.{0,50}(?:reject|den|fail)|execution reverted|insufficient funds/i.test(message)) {
      return { code, message };
    }
    cause = cause.cause;
  }
  throw error;
}

async function broadcastSigned(client: AtlanticConnection["publicClient"], fields: NativeFields,
  sender: PrivateKeyAccount, onSubmitting: (hash: Hash) => void, expectDenial = false) {
  if (!expectDenial) {
    const approved = await client.readContract({
      address: fields.payer, abi: sponsorAbi, functionName: "canPay", args: [paymentContext(fields, sender.address)],
    });
    requireThat(approved, "Sponsorship policy declined the evidence request before signing");
  }
  const raw = await signSponsoredTransaction(fields, sender);
  const expected = keccak256(raw);
  let hash: Hash;
  try {
    hash = await submitRaw(client, raw, onSubmitting);
  } catch (error) {
    if (!expectDenial) throw error;
    return { kind: "rpc-rejected" as const, hash: expected, ...parsedPreInclusionRejection(error) };
  }
  requireThat(hash === expected, "Atlantic returned a hash that differs from the signed envelope");
  const proof = await isolateReceipt(client, fields.payer, hash, { nonce: fields.nonce, target: fields.to });
  requireThat(sameAddress(proof.transaction.from, sender.address) && sameAddress(proof.transaction.to, fields.to)
    && proof.transaction.type === NATIVE_TRANSACTION_TYPE, "Receipt does not match the signed native call");
  return { kind: "included" as const, ...proof };
}

async function sponsorConnection() {
  const deployment = completedDeployment();
  const owner = signer("ATLANTIC_OPERATOR_KEY");
  const issuer = signer("VOUCHER_ISSUER_PRIVATE_KEY");
  requireThat(sameAddress(deployment.owner, owner.address) && sameAddress(deployment.issuer, issuer.address),
    "Operator and issuer keys must match the deployment manifest");
  const connection = await connectAtlantic();
  const { publicClient: client } = connection;
  const [ownerOnChain, issuerOnChain, configuredCaller] = await Promise.all([
    client.readContract({ address: deployment.sponsor, abi: sponsorAbi, functionName: "owner" }),
    client.readContract({ address: deployment.sponsor, abi: sponsorAbi, functionName: "issuer" }),
    client.readContract({ address: deployment.sponsor, abi: sponsorAbi, functionName: "nativeCaller" }),
  ]);
  requireThat(sameAddress(ownerOnChain, owner.address) && sameAddress(issuerOnChain, issuer.address)
    && sameAddress(configuredCaller, deployment.nativeCaller), "Proof requires your configured sponsor contract");
  return { connection, client, deployment, owner, issuer };
}

function assertRegistration(
  result: Awaited<ReturnType<typeof broadcastSigned>>, wallet: Address, deployment: CompletedDeployment,
) {
  const expectedCaller = sameAddress(deployment.nativeCaller, zeroAddress) ? wallet : deployment.nativeCaller;
  requireThat(result.kind === "included" && result.receipt.status === "0x1" && result.payer === "sponsor"
    && result.senderBefore === 0n && result.senderAfter === 0n
    && sameAddress(result.authorization?.caller, expectedCaller), "Zero-PHRS sponsorship or callback identity was unverified");
  assertRegistrationEvent(result.receipt, wallet, deployment.onboarding);
  return result;
}

async function pilot() {
  const { connection, client, deployment, owner, issuer } = await sponsorConnection();
  const a = signer("ATLANTIC_A_KEY");
  requireThat(![owner.address, issuer.address, deployment.enroller].some((role) => sameAddress(role, a.address)),
    "Use a new controlled wallet for the activation pilot");
  const { path, save, recording } = startEvidence("pilot", { chainId: ATLANTIC_CHAIN_ID, deployment, wallet: a.address });
  const activation = await activateAndSweep(connection, owner, a, grantWei, (step, hash) => recording(step)(hash));
  save({ activation });
  await grantQuota(client, deployment, owner, a.address, recording("quotaGrant"));
  const before = await quotas(client, deployment.sponsor, a.address);
  const registration = encodeFunctionData({ abi: onboardingAbi, functionName: "register" });
  const fields = await prepareFields(client, deployment, issuer, a.address, deployment.onboarding, registration);
  const observed = await broadcastSigned(client, fields, a, recording("registration"));
  save({ observedRegistration: observed });
  const proof = assertRegistration(observed, a.address, deployment);
  const after = await quotas(client, deployment.sponsor, a.address, proof.block.number);
  requireThat(after.used === before.used + 1, "Pilot registration must consume one sponsorship attempt");
  save({ status: "verified", before, after, registration: proof });
  console.log(`Fresh-wallet registration ${proof.explorer}\nEvidence ${path}`);
}

async function snapshot(client: AtlanticConnection["publicClient"], payer: Address, address: Address, at: bigint) {
  const [state, balance, active] = await Promise.all([
    quotas(client, payer, address, at),
    client.getBalance({ address, blockNumber: at }),
    accountExists(client, address, quantity(at)),
  ]);
  return { address, balance, active, quota: state };
}

async function boundary() {
  const { connection, client, deployment, owner, issuer } = await sponsorConnection();
  const a = signer("ATLANTIC_A_KEY");
  const b = signer("ATLANTIC_B_KEY");
  const c = signer("ATLANTIC_C_KEY");
  const roles = [a.address, b.address, c.address, owner.address, issuer.address, deployment.enroller];
  requireThat(new Set(roles.map((address) => address.toLowerCase())).size === roles.length, "A, B, C and operators must be distinct");
  const { path, save, recording } = startEvidence("boundary", {
    chainId: ATLANTIC_CHAIN_ID, deployment, accounts: { A: a.address, B: b.address, C: c.address },
  });

  const [activeA, activeB, balanceC, activeC] = await Promise.all([
    accountExists(client, a.address), accountExists(client, b.address),
    client.getBalance({ address: c.address }), accountExists(client, c.address),
  ]);
  const preparations: Record<string, unknown> = {};
  if (!activeA) {
    preparations.A = await activateAndSweep(connection, owner, a, grantWei, (step, hash) => recording(`A-${step}`)(hash));
    save({ preparations });
  }
  if (!activeB) {
    preparations.B = await activateAndSweep(connection, owner, b, grantWei, (step, hash) => recording(`B-${step}`)(hash));
    save({ preparations });
  }
  if (!activeC || balanceC < diagnosticWei) {
    const hash = await broadcastOrdinary(client, owner, { to: c.address, value: diagnosticWei }, recording("diagnosticFunding"));
    const receipt = await receiptFor(client, hash);
    requireThat(receipt.status === "0x1", "C diagnostic gas funding reverted");
    preparations.C = { hash, explorer: explorer(hash), receipt };
    save({ preparations });
  }
  const [balanceB, stateC, registeredB] = await Promise.all([
    client.getBalance({ address: b.address }),
    quotas(client, deployment.sponsor, c.address),
    client.readContract({ address: deployment.onboarding, abi: onboardingAbi, functionName: "registered", args: [b.address] }),
  ]);
  requireThat(balanceB === 0n && !registeredB, "B must be active, unregistered and hold zero PHRS");
  requireThat(stateC.limit === 0 && stateC.used === 0 && !stateC.enabled, "Account C must have zero quota");
  await grantQuota(client, deployment, owner, a.address, recording("quotaGrantA"));
  await grantQuota(client, deployment, owner, b.address, recording("quotaGrantB"));

  const block = await client.getBlock({ blockTag: "finalized" });
  const [startA, startB, startC, initialVault] = await Promise.all([
    snapshot(client, deployment.sponsor, a.address, block.number),
    snapshot(client, deployment.sponsor, b.address, block.number),
    snapshot(client, deployment.sponsor, c.address, block.number),
    vault(client, deployment.sponsor, block.number),
  ]);
  requireThat(startA.active && startB.active && startC.active && initialVault > 0n, "A, B and C must be active and the vault funded");
  save({
    preparations,
    initial: { block: block.number, A: startA, B: startB, C: startC, vaultWei: initialVault },
  });

  const zero = encodeFunctionData({ abi: fixtureAbi, functionName: "record", args: [0n] });
  const approvedFields = await prepareFields(client, deployment, issuer, a.address, deployment.fixture, zero);
  const reverted = await broadcastSigned(client, approvedFields, a, recording("approvedApplicationRevert"));
  save({ approvedApplicationRevert: reverted });
  requireThat(reverted.kind === "included" && reverted.receipt.status === "0x0" && reverted.payer === "sponsor"
    && reverted.approvals.length === 1, "Expected a sponsor-paid application revert");
  const afterA = await quotas(client, deployment.sponsor, a.address, reverted.block.number);
  const afterB = await quotas(client, deployment.sponsor, b.address, reverted.block.number);
  requireThat(afterA.used === startA.quota.used + 1 && unchanged(afterB, startB.quota),
    "Application revert must consume only A’s quota");
  save({ approvedApplicationRevert: { ...reverted, quotaA: afterA, quotaB: afterB } });

  const positive = encodeFunctionData({ abi: fixtureAbi, functionName: "record", args: [1n] });
  const deniedFields = await prepareFields(client, deployment, issuer, c.address, deployment.fixture, positive);
  const policy = await client.readContract({
    address: deployment.sponsor, abi: sponsorAbi, functionName: "canPay", args: [paymentContext(deniedFields, c.address)],
  });
  requireThat(!policy, "Account C must fail the policy check");
  const denied = await broadcastSigned(client, deniedFields, c, recording("unauthorizedNativeRequest"), true);
  save({ unauthorizedNativeRequest: { ...denied, sender: c.address, signingHash: nativeSigningHash(deniedFields) } });
  if (denied.kind === "included") {
    requireThat(denied.receipt.status === "0x0" && denied.payer === "sender" && denied.approvals.length === 0,
      "An included denial must fail, preserve the sponsor vault and charge C");
  }
  const directFields = { ...deniedFields, payerData: "0x" as const,
    nonce: BigInt(await client.getTransactionCount({ address: c.address, blockTag: "pending" })) };
  const args = [paymentContext(directFields, c.address)] as const;
  const { result } = await client.simulateContract({
    account: c.address, address: deployment.sponsor, abi: sponsorAbi, functionName: "willPay", args,
  });
  requireThat(result === false, "Direct callback did not deny an unauthorized request");
  const directData = encodeFunctionData({ abi: sponsorAbi, functionName: "willPay", args });
  const directHash = await broadcastOrdinary(client, c, { to: deployment.sponsor, data: directData }, recording("unauthorizedDirectCall"));
  const direct = await isolateReceipt(client, deployment.sponsor, directHash);
  const [directA, directB, directC] = await Promise.all(
    [a, b, c].map((role) => quotas(client, deployment.sponsor, role.address, direct.block.number)),
  );
  save({ unauthorizedDirectCall: { ...direct, simulatedResult: result, quotas: { A: directA, B: directB, C: directC } } });
  requireThat(direct.transaction.type !== NATIVE_TRANSACTION_TYPE && direct.receipt.status === "0x1"
    && direct.approvals.length === 0 && direct.payer === "sender"
    && unchanged(directA, afterA) && unchanged(directB, startB.quota) && unchanged(directC, startC.quota),
    "Direct request must return false, be self-paid and preserve every quota");
  const register = encodeFunctionData({ abi: onboardingAbi, functionName: "register" });
  const bFields = await prepareFields(client, deployment, issuer, b.address, deployment.onboarding, register);
  const observed = await broadcastSigned(client, bFields, b, recording("bControl"));
  save({ bControl: observed });
  const control = assertRegistration(observed, b.address, deployment);
  const bAfter = await quotas(client, deployment.sponsor, b.address, control.block.number);
  requireThat(bAfter.used === startB.quota.used + 1, "B control must use one attempt");
  save({ status: "verified", bControl: { ...control, quotaBefore: startB.quota, quotaAfter: bAfter, preactivated: startB.active } });
  console.log(`A application revert ${reverted.explorer}\nDirect denial ${direct.explorer}\nB control ${control.explorer}\nEvidence ${path}`);
}

async function faucetFields(client: AtlanticConnection["publicClient"], from: Address,
  action: Pick<NativeFields, "data" | "gasLimit" | "to">,
): Promise<NativeFields> {
  const [quote, nonce] = await Promise.all([latestPrice(client), client.getTransactionCount({ address: from, blockTag: "pending" })]);
  return {
    ...action, chainId: ATLANTIC_CHAIN_ID, nonce: BigInt(nonce), maxFeePerGas: quote.fee,
    maxPriorityFeePerGas: 0n, value: 0n, payer: faucetSponsor, payerData: "0x",
  };
}

async function registerWithFaucet(client: AtlanticConnection["publicClient"], wallet: PrivateKeyAccount,
  fields: NativeFields, cap: bigint, save: (details: Record<string, unknown>) => void,
) {
  const dryRun = await client.simulateContract({ address: faucetSponsor, abi: sponsorAbi, functionName: "willPay",
    args: [paymentContext(fields, wallet.address)], account: wallet.address });
  requireThat(dryRun.result && cap >= fields.maxFeePerGas, "FaucetSponsor declined the activated wallet before broadcast");
  const raw = await signSponsoredTransaction(fields, wallet);
  const hash = await submitRaw(client, raw, (registrationHash) => save({ registrationHash }));
  const registration = await isolateReceipt(client, faucetSponsor, hash);
  save({ registration });
  requireThat(registration.receipt.status === "0x1" && registration.payer === "sponsor"
    && registration.transaction.type === NATIVE_TRANSACTION_TYPE && sameAddress(registration.transaction.from, wallet.address)
    && sameAddress(registration.transaction.to, fields.to) && registration.transaction.input === fields.data
    && registration.senderBefore === 0n && registration.senderAfter === 0n,
    "Zero-PHRS FaucetSponsor registration was not reconciled");
  assertRegistrationEvent(registration.receipt, wallet.address, fields.to);
  return registration;
}

async function faucetRegistration() {
  const wallet = signer("ATLANTIC_WARMUP_KEY");
  const owner = signer("ATLANTIC_OPERATOR_KEY");
  const deployment = loadDeployment();
  requireThat(deployment?.onboarding && sameAddress(deployment.owner, owner.address),
    "The warmup requires your deployed onboarding contract and its deployment owner");
  requireThat(![owner.address, deployment.issuer, deployment.enroller].some((role) => sameAddress(role, wallet.address)),
    "Use a fresh controlled wallet for the FaucetSponsor warmup");
  const target = deployment.onboarding;
  const connection = await connectAtlantic();
  const client = connection.publicClient;
  const data = encodeFunctionData({ abi: onboardingAbi, functionName: "register" });
  const action = { to: target, data, gasLimit: 100_000n };
  const initialFields = await faucetFields(client, owner.address, action);
  const [cap, locked, preflight] = await Promise.all([
    client.readContract({ address: SPONSOR_REGISTRY, abi: registryAbi, functionName: "maxGasPriceOf", args: [faucetSponsor] }),
    vault(client, faucetSponsor),
    client.simulateContract({ address: faucetSponsor, abi: sponsorAbi, functionName: "willPay",
      args: [paymentContext(initialFields, owner.address)], account: owner.address }),
  ]);
  requireThat(preflight.result && cap >= initialFields.maxFeePerGas && locked >= initialFields.gasLimit * initialFields.maxFeePerGas,
    "The funded campaign FaucetSponsor declined the registration preflight");

  const path = evidencePath("faucet-registration");
  let evidence: Record<string, unknown> = {
    status: "in-progress", mode: "faucet-warmup-registration", chainId: ATLANTIC_CHAIN_ID,
    wallet: wallet.address, funder: owner.address, target, payer: faucetSponsor,
  };
  mkdirSync(dirname(path), { recursive: true });
  const lock = join(dirname(deploymentPath()), `faucet-${wallet.address.toLowerCase()}.lock`);
  writeFileSync(lock, `${path}\n`, { flag: "wx", mode: 0o600 });
  let submissionPending = false;
  function save(details: Record<string, unknown>) {
    evidence = { ...evidence, ...details };
    writeJson(path, evidence);
  }
  try {
    writeFileSync(path, `${JSON.stringify(evidence, null, 2)}\n`, { flag: "wx" });
    const activation = await activateAndSweep(connection, owner, wallet, parseEther("0.001"), (step, hash) => {
      save({ [step]: hash });
      submissionPending = true;
    });
    save({ activation });
    const fields = await faucetFields(client, wallet.address, action);
    const registration = await registerWithFaucet(client, wallet, fields, cap, save);
    save({ status: "verified" });
    submissionPending = false;
    console.log(`FaucetSponsor registration ${registration.explorer}\nEvidence ${path}`);
  } finally {
    if (!submissionPending) unlinkSync(lock);
  }
}

async function verifyHostedActivation(
  client: AtlanticConnection["publicClient"], funder: Address, wallet: Address, fundingHash: Hash, sweepHash: Hash,
) {
  const [fundingReceipt, sweepReceipt, funding, sweep] = await Promise.all([
    receiptFor(client, fundingHash), receiptFor(client, sweepHash),
    rawTransaction(client, fundingHash), rawTransaction(client, sweepHash),
  ]);
  const fundingBlock = BigInt(fundingReceipt.blockNumber);
  const sweepBlock = BigInt(sweepReceipt.blockNumber);
  requireThat(fundingReceipt.status === "0x1" && sweepReceipt.status === "0x1" && fundingBlock < sweepBlock
    && funding.blockHash === fundingReceipt.blockHash && sweep.blockHash === sweepReceipt.blockHash
    && sameAddress(funding.from, funder) && sameAddress(funding.to, wallet)
    && sameAddress(sweep.from, wallet) && sameAddress(sweep.to, funder)
    && funding.input === "0x" && sweep.input === "0x",
    "Expected the finalized operator grant and wallet return transfer");
  const grantWei = BigInt(funding.value);
  const sweepFeeWei = BigInt(sweepReceipt.gasUsed) * BigInt(sweepReceipt.effectiveGasPrice);
  const fundingFeeWei = BigInt(fundingReceipt.gasUsed) * BigInt(fundingReceipt.effectiveGasPrice);
  const [initialBalanceWei, balanceAfterSweepWei, initialNonce, nonceAfterSweep] = await Promise.all([
    client.getBalance({ address: wallet, blockNumber: fundingBlock - 1n }),
    client.getBalance({ address: wallet, blockNumber: sweepBlock }),
    client.getTransactionCount({ address: wallet, blockNumber: fundingBlock - 1n }),
    client.getTransactionCount({ address: wallet, blockNumber: sweepBlock }),
  ]);
  requireThat(initialBalanceWei === 0n && initialNonce === 0 && nonceAfterSweep === 1 && balanceAfterSweepWei === 0n
    && grantWei > 0n && BigInt(sweep.value) + sweepFeeWei === grantWei,
    "The wallet must start at zero PHRS and return to zero on its first outgoing transaction");
  return {
    initialBalanceWei, initialNonce, fundingHash, fundingExplorer: explorer(fundingHash), fundingReceipt,
    sweepHash, sweepExplorer: explorer(sweepHash), sweepReceipt, grantWei, fundingFeeWei, sweepFeeWei,
    returnedWei: BigInt(sweep.value), nonceAfterSweep, balanceAfterSweepWei,
  };
}

async function hostedProof(fundingHash: Hash, sweepHash: Hash, registrationHash: Hash) {
  const deployment = loadDeployment();
  requireThat(deployment?.onboarding, "The deployment manifest must identify WelcomeOnboarding");
  const target = deployment.onboarding;
  const funder = deployment.enroller;
  const { publicClient: client } = await connectAtlantic({ batch: true, timeout: 35_000, retryCount: 2 });
  const registration = await isolateReceipt(client, faucetSponsor, registrationHash);
  const wallet = registration.transaction.from;
  const calldata = encodeFunctionData({ abi: onboardingAbi, functionName: "register" });
  requireThat(registration.transaction.type === NATIVE_TRANSACTION_TYPE && registration.receipt.status === "0x1"
    && sameAddress(registration.transaction.to, target) && registration.transaction.input === calldata
    && registration.payer === "sponsor" && registration.senderBefore === 0n && registration.senderAfter === 0n,
    "Expected a finalized zero-PHRS registration with an exact FaucetSponsor debit");
  assertRegistrationEvent(registration.receipt, wallet, target);
  const activation = await verifyHostedActivation(client, funder, wallet, fundingHash, sweepHash);
  requireThat(BigInt(activation.sweepReceipt.blockNumber) < registration.block.number
    && BigInt(registration.transaction.nonce) === BigInt(activation.nonceAfterSweep),
    "The return transfer must precede registration and use the preceding wallet nonce");
  const path = evidencePath("browser-warmup");
  writeJson(path, {
    status: "verified", mode: "hosted-warmup-registration", chainId: ATLANTIC_CHAIN_ID,
    wallet, funder, target, payer: faucetSponsor, activation, registration,
  });
  console.log("Hosted FaucetSponsor registration " + registration.explorer + "\nEvidence " + path);
}

async function playgroundProof(registrationHash: Hash, testHashes: [Hash, Hash]) {
  const deployment = loadDeployment();
  requireThat(deployment?.onboarding && deployment.playground, "The manifest must identify WelcomeOnboarding and SponsoredPlayground");
  const { playground, onboarding } = deployment;
  const { publicClient: client } = await connectAtlantic({ batch: true, timeout: 35_000, retryCount: 2 });
  const registration = await isolateReceipt(client, faucetSponsor, registrationHash);
  const wallet = registration.transaction.from;
  requireThat(registration.transaction.type === NATIVE_TRANSACTION_TYPE && registration.receipt.status === "0x1"
    && sameAddress(registration.transaction.to, onboarding) && registration.payer === "sponsor"
    && registration.transaction.input === encodeFunctionData({ abi: onboardingAbi, functionName: "register" })
    && BigInt(registration.transaction.value) === 0n
    && registration.senderBefore === 0n && registration.senderAfter === 0n, "Expected a finalized zero-PHRS sponsored registration");
  assertRegistrationEvent(registration.receipt, wallet, onboarding);

  const testTopic = toEventSelector("TestRun(address,uint8)");
  const actionCount = (blockNumber: bigint) => client.readContract({
    address: playground, abi: playgroundAbi, functionName: "actionsUsed", args: [wallet], blockNumber,
  });
  const tests = [];
  let previous = registration;
  for (const hash of testHashes) {
    const observed = await isolateReceipt(client, faucetSponsor, hash);
    requireThat(observed.block.number > previous.block.number && observed.receipt.status === "0x1"
      && observed.transaction.type === NATIVE_TRANSACTION_TYPE && observed.payer === "sponsor"
      && sameAddress(observed.transaction.from, wallet) && sameAddress(observed.transaction.to, playground)
      && observed.transaction.input === playgroundCall.selector && BigInt(observed.transaction.value) === 0n
      && observed.senderBefore === 0n && observed.senderAfter === 0n, "Expected a finalized zero-PHRS sponsored test call in order");
    const event = observed.receipt.logs.find((log) => sameAddress(log.address, playground) && log.topics[0] === testTopic);
    requireThat(event, "The test receipt has no TestRun event");
    const { args } = decodeEventLog({ abi: playgroundAbi, eventName: "TestRun", data: event.data, topics: event.topics });
    const [before, after] = await Promise.all([actionCount(observed.block.number - 1n), actionCount(observed.block.number)]);
    requireThat(sameAddress(args.wallet, wallet) && args.count === after && before === tests.length && after === before + 1,
      "The test call did not increase the connected wallet's on-chain count");
    tests.push({ ...observed, countBefore: before, countAfter: after });
    previous = observed;
  }
  const path = evidencePath("playground");
  writeJson(path, { status: "verified", chainId: ATLANTIC_CHAIN_ID, wallet, onboarding, playground, payer: faucetSponsor, registration, tests });
  console.log(`Sponsored registration ${registration.explorer}\n${tests.map((test) => test.explorer).join("\n")}\nEvidence ${path}`);
}

async function verifyFaucetFixture(
  client: AtlanticConnection["publicClient"], fixture: Address, hash: Hash, value: 0n | 1n,
) {
  const observed = await isolateReceipt(client, faucetSponsor, hash);
  const calldata = encodeFunctionData({ abi: fixtureAbi, functionName: "record", args: [value] });
  requireThat(observed.transaction.type === NATIVE_TRANSACTION_TYPE && observed.payer === "sponsor"
    && sameAddress(observed.transaction.to, fixture) && observed.transaction.input === calldata
    && observed.receipt.status === (value === 0n ? "0x0" : "0x1"),
    "Expected the recorded native fixture outcome with a reconciled FaucetSponsor fee");
  if (value === 1n) {
    const event = observed.receipt.logs.find((log) => sameAddress(log.address, fixture)
      && log.topics[0] === toEventSelector("Recorded(address,uint256)"));
    requireThat(event, "The control receipt has no Recorded event");
    const { args } = decodeEventLog({ abi: fixtureAbi, eventName: "Recorded", data: event.data, topics: event.topics });
    requireThat(sameAddress(args.wallet, observed.transaction.from) && args.value === value,
      "The control event must record the original sender and expected value");
  }
  return observed;
}

async function assignedProof(revertHash: Hash, denialHash: Hash, controlHash: Hash) {
  const deployment = loadDeployment();
  requireThat(deployment?.sponsor && deployment.fixture, "The manifest must identify your sponsor and boundary fixture");
  const { sponsor, fixture } = deployment;
  const { publicClient: client } = await connectAtlantic({ batch: true, timeout: 35_000, retryCount: 2 });
  const direct = await isolateReceipt(client, sponsor, denialHash);
  const revert = await verifyFaucetFixture(client, fixture, revertHash, 0n);
  const control = await verifyFaucetFixture(client, fixture, controlHash, 1n);
  const [a, b, c] = [revert.transaction.from, control.transaction.from, direct.transaction.from];
  requireThat(new Set([a, b, c].map((address) => address.toLowerCase())).size === 3
    && direct.block.number < revert.block.number && revert.block.number < control.block.number,
    "Expected distinct A/B/C accounts and a control after both boundary cases");
  requireThat(direct.transaction.type === "0x2" && direct.receipt.status === "0x1"
    && sameAddress(direct.transaction.to, sponsor) && direct.payer === "sender" && direct.approvals.length === 0,
    "Expected C's direct call to the deployed policy with a reconciled sender fee");
  const { functionName, args } = decodeFunctionData({ abi: sponsorAbi, data: direct.transaction.input });
  requireThat(functionName === "willPay" && sameAddress(args[0].sender, c) && args[0].payerData === "0x"
    && args[0].chainId === BigInt(ATLANTIC_CHAIN_ID) && args[0].calls.length === 1
    && sameAddress(args[0].calls[0].to, fixture) && args[0].calls[0].value === 0n,
    "Expected C's own unsigned authorization context for the deployed fixture");
  const { result } = await client.simulateContract({
    address: sponsor, abi: sponsorAbi, functionName: "willPay", args, account: c, blockNumber: direct.block.previousNumber,
  });
  requireThat(result === false, "The direct callback must deny C's request");
  const wallets = [a, b, c] as const;
  const initial = await Promise.all(wallets.map((wallet) => quotas(client, sponsor, wallet, direct.block.previousNumber)));
  const final = await Promise.all(wallets.map((wallet) => quotas(client, sponsor, wallet, control.block.number)));
  requireThat(initial[0].limit > initial[0].used && initial[1].limit > initial[1].used && initial[2].limit === 0
    && initial.every((before, index) => unchanged(before, final[index])),
    "The comparison must preserve each WelcomeSponsor quota");
  const path = evidencePath("assigned-comparison");
  writeJson(path, {
    status: "verified", mode: "assigned-wallet-comparison", chainId: ATLANTIC_CHAIN_ID, sponsor, fixture,
    faucetSponsor, accounts: { A: a, B: b, C: c }, initial, final, directApproved: result, direct, revert, control,
  });
  console.log("Verified assigned-wallet boundary receipts and FaucetSponsor control\nEvidence " + path);
}

async function warmup() {
  const wallet = signer("ATLANTIC_A_KEY");
  const { publicClient: client } = await connectAtlantic();
  requireThat(await accountExists(client, wallet.address), "Warmup requires an activated wallet under your control");
  const { path, save, recording } = startEvidence("warmup", { chainId: ATLANTIC_CHAIN_ID, wallet: wallet.address });
  const fields = await faucetFields(client, wallet.address, { gasLimit: 54_000n, to: wallet.address, data: "0x" });
  const raw = await signSponsoredTransaction(fields, wallet);
  const hash = await submitRaw(client, raw, recording("valid"));
  requireThat(hash === keccak256(raw), "Unexpected FaucetSponsor warmup hash");
  const valid = await isolateReceipt(client, faucetSponsor, hash);
  save({ valid });
  requireThat(valid.receipt.status === "0x1" && valid.payer === "sponsor", "FaucetSponsor success was not reconciled");
  const before = await client.getBalance({ address: wallet.address });
  // This controlled no-op request lies below intrinsic gas and cannot run an application call.
  const denied = await broadcastSigned(client, {
    ...fields, nonce: BigInt(await client.getTransactionCount({ address: wallet.address, blockTag: "pending" })),
    gasLimit: 20_000n,
  }, wallet, recording("denied"), true);
  requireThat(denied.kind === "rpc-rejected", "Expected the intrinsic-gas request to fail admission");
  const after = await client.getBalance({ address: wallet.address });
  requireThat(after === before, "Warmup denial changed sender balance");
  save({ status: "verified", denied: { ...denied, before, after } });
  console.log(`FaucetSponsor ${valid.explorer}\nEvidence ${path}`);
}

await run(async () => {
  const args = process.argv.slice(2);
  if (args[0] === "--playground-proof") {
    const [, register, first, second] = args;
    requireThat(args.length === 4 && isHash(register) && isHash(first) && isHash(second),
      "Use --playground-proof <registration hash> <first test hash> <second test hash>");
    await playgroundProof(register, [first, second]);
    return;
  }
  if (args[0] === "--hosted-proof") {
    const [, funding, sweep, register] = args;
    requireThat(args.length === 4 && isHash(funding) && isHash(sweep) && isHash(register),
      "Use --hosted-proof <activation grant hash> <return transfer hash> <registration hash>");
    await hostedProof(funding, sweep, register);
    return;
  }
  if (args[0] === "--assigned-proof") {
    const [, revert, denial, control] = args;
    requireThat(args.length === 4 && isHash(revert) && isHash(denial) && isHash(control),
      "Use --assigned-proof <Account A revert hash> <Account C direct denial hash> <Account B control hash>");
    await assignedProof(revert, denial, control);
    return;
  }
  requireThat(args.length <= 1 && (args.length === 0 || ["--pilot", "--warmup", "--faucet-register"].includes(args[0])),
    "Use verify:atlantic with no arguments, --pilot, --warmup, --faucet-register, --playground-proof, --hosted-proof or --assigned-proof");
  if (args[0] === "--warmup") await warmup();
  else if (args[0] === "--faucet-register") await faucetRegistration();
  else if (args[0] === "--pilot") await pilot();
  else await boundary();
});
