import { parseAbi, toFunctionSelector } from "viem";
import type { ActionId } from "./model";

export { atlantic, ATLANTIC_CHAIN_ID, ATLANTIC_EXPLORER, ATLANTIC_RPC, SPONSOR_REGISTRY } from "./network";

export const sponsorAbi = parseAbi([
  "struct SponsoredCall { address to; uint256 value; bytes data; }",
  "struct PaymentContext { uint256 chainId; address sender; uint64 nonce; uint64 gasLimit; uint256 maxFeePerGas; uint256 maxPriorityFeePerGas; SponsoredCall[] calls; bytes payerData; }",
  "function willPay(PaymentContext ctx) returns (bool)",
  "function canPay(PaymentContext ctx) view returns (bool)",
  "function supportsInterface(bytes4 interfaceId) view returns (bool)",
  "function owner() view returns (address)",
  "function issuer() view returns (address)",
  "function enroller() view returns (address)",
  "function nativeCaller() view returns (address)",
  "function paused() view returns (bool)",
  "function globalBudgetWei() view returns (uint256)",
  "function allocatedWei() view returns (uint256)",
  "function demoBudgetWei() view returns (uint256)",
  "function demoAllocatedWei() view returns (uint256)",
  "function demoAttempts() view returns (uint32)",
  "function demoWalletBudgetWei() view returns (uint256)",
  "function quotas(address wallet) view returns (uint32 limit, uint32 used, uint256 allocationWei, uint256 reservedWei, bool enabled)",
  "function rules(address target, bytes4 selector) view returns (uint64 gasLimit, uint64 feeCap, bool enabled)",
  "function usedNonces(address wallet, uint64 nonce) view returns (bool)",
  "function grantQuota(address wallet, uint32 limit, uint256 allocationWei)",
  "function enrollDemo(address wallet)",
  "function setRule(address target, bytes4 selector, uint64 gasLimit, uint64 feeCap, bool enabled)",
  "function setPaused(bool paused)",
  "function setWalletEnabled(address wallet, bool enabled)",
  "function setBudgets(uint256 globalBudgetWei, uint256 demoBudgetWei)",
  "function setIssuer(address issuer)",
  "function setEnroller(address enroller)",
  "function setRegistryGasPrice(uint256 maxGasPrice)",
  "function requestVaultWithdrawal(uint256 amount)",
  "function claimVaultWithdrawal()",
  "function recoverWithdrawnFunds(address recipient, uint256 amount)",
  "event SponsorshipApproved(address indexed sender, uint64 indexed nonce, address indexed target, bytes4 selector, uint256 exposureWei, address caller)",
  "event RuleSet(address indexed target, bytes4 indexed selector, uint64 gasLimit, uint64 feeCap, bool enabled)",
  "event QuotaGranted(address indexed wallet, uint32 limit, uint256 allocationWei, bool demo)",
]);

export const onboardingAbi = parseAbi([
  "function registered(address wallet) view returns (bool)",
  "function hasBadge(address wallet) view returns (bool)",
  "function register()",
  "function claimWelcomeBadge()",
  "event Registered(address indexed wallet)",
  "event WelcomeBadgeClaimed(address indexed wallet)",
]);

export const registryAbi = parseAbi([
  "function lockedBalanceOf(address payer) view returns (uint256)",
  "function maxGasPriceOf(address payer) view returns (uint256)",
  "function withdrawalOf(address payer) view returns (uint256 amount, uint256 readyAt)",
  "function lock() payable",
  "function lockFor(address payer) payable",
  "function setMaxGasPrice(uint256 maxGasPrice)",
  "function withdraw(uint256 amount)",
  "function claim()",
]);

export const fixtureAbi = parseAbi([
  "function record(uint256 value)",
  "event Recorded(address indexed wallet, uint256 value)",
]);

export const playgroundAbi = parseAbi([
  "function onboarding() view returns (address)",
  "function MAX_CALLS_PER_WALLET() view returns (uint8)",
  "function actionsUsed(address wallet) view returns (uint8)",
  "function runTest()",
  "event TestRun(address indexed wallet, uint8 count)",
]);

export const playgroundCall = { name: "runTest", selector: toFunctionSelector("runTest()") } as const;

export const actionFunctions = {
  register: { name: "register", selector: toFunctionSelector("register()") },
  claimBadge: { name: "claimWelcomeBadge", selector: toFunctionSelector("claimWelcomeBadge()") },
} as const satisfies Record<Exclude<ActionId, "runTest">, { name: string; selector: string }>;
