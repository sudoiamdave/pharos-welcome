import type { Address, Hex } from "viem";

export type ActionId = "register" | "claimBadge" | "runTest";
export type SponsorshipMode = "welcome" | "faucet-warmup";

export type AppConfig = {
  configured: boolean;
  chainId: number;
  rpcUrl: string;
  explorerUrl: string;
  sponsor: Address | null;
  onboarding: Address | null;
  playground?: Address | null;
  registry: Address;
  funder?: Address | null;
  sponsorshipMode?: SponsorshipMode;
  sponsorshipPayer?: Address | null;
};

export type TransactionStatus = "pending" | "confirmed" | "failed" | "rejected";

export type TransactionRecord = {
  hash: Hex;
  wallet: Address;
  action: ActionId | "other";
  status: TransactionStatus;
  payer: "sponsor" | "sender" | "unresolved";
  sponsorshipPayer?: Address;
  feeWei: string | null;
  blockNumber: string | null;
  timestamp: number | null;
  note?: string;
};

export type ActivationState = {
  phase: "funding" | "sweep" | "confirming" | "complete" | "enrolling" | "failed";
  fundingHash?: Hex;
  sweepHash?: Hex;
  enrollmentHash?: Hex;
  sweep?: { to: Address; valueWei: string; gas: string; priceWei: string; nonce: number };
  message?: string;
};

export type WalletStatus = {
  configured: boolean;
  chainId: number;
  address: Address;
  balanceWei: string | null;
  active: boolean;
  registered: boolean;
  hasBadge: boolean;
  playground?: { limit: number; used: number; remaining: number };
  remaining: number;
  limit: number;
  used: number;
  eligibility: "setup" | "activation-required" | "invite-required" | "eligible" | "exhausted" | "unavailable";
  actions: { id: ActionId; eligible: boolean; reason?: string }[];
  activation?: ActivationState;
  history: TransactionRecord[];
  sponsorshipMode?: SponsorshipMode;
};

export type NativeFieldsJson = {
  chainId: number;
  nonce: string;
  maxPriorityFeePerGas: string;
  maxFeePerGas: string;
  gasLimit: string;
  to: Address;
  value: string;
  data: Hex;
  payer: Address;
  payerData: Hex;
};

export type SponsorQuote = { transaction: NativeFieldsJson; expiresAt: number };

export type AdminData = {
  sponsor: Address;
  owner: Address;
  finalizedBlock: string;
  indexedBlock: string | null;
  lockedWei: string;
  feeCapWei: string;
  globalBudgetWei: string;
  allocatedWei: string;
  demoBudgetWei: string;
  demoAllocatedWei: string;
  paused: boolean;
  approvedCount: number;
  confirmedSucceeded: number;
  confirmedFailed: number;
  senderPaidFailed: number;
  onboardedWallets: number;
  verifiedSpendWei: string;
  unresolvedCount: number;
  wallets: { address: Address; sponsored: number; succeeded: number; failed: number; spendWei: string }[];
  history: TransactionRecord[];
  spending: { date: string; spendWei: string; count: number }[];
  rules: { target: Address; selector: Hex; enabled: boolean; gasLimit: string; feeCapWei: string }[];
};
