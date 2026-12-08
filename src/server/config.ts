import { getAddress, isAddress, isHex, parseEther, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { AppConfig } from "../lib/model";
import { ATLANTIC_CHAIN_ID, ATLANTIC_EXPLORER, ATLANTIC_RPC, SPONSOR_REGISTRY } from "../lib/network";
import { database } from "./db";
import { ApiError } from "./http";

function address(value?: string): Address | null {
  return value && isAddress(value) ? getAddress(value) : null;
}

function account(value?: string) {
  return value && value.length === 66 && isHex(value, { strict: true }) ? privateKeyToAccount(value as Hex) : null;
}

function decimal(value?: string): bigint | null {
  return value && /^[0-9]{1,78}$/.test(value) ? BigInt(value) : null;
}

function url(value?: string): string | null {
  try {
    const parsed = new URL(value ?? "");
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

export function settings() {
  const env = process.env;
  const originUrl = url(env.APP_ORIGIN);
  return {
    origin: originUrl ? new URL(originUrl).origin : undefined,
    dbPath: env.WELCOME_DB_PATH || ".data/welcome.sqlite",
    rpcUrl: url(env.ATLANTIC_RPC_URL),
    sponsor: address(env.WELCOME_SPONSOR_ADDRESS),
    onboarding: address(env.WELCOME_ONBOARDING_ADDRESS),
    registry: address(env.WELCOME_REGISTRY_ADDRESS) ?? getAddress(SPONSOR_REGISTRY),
    deployBlock: decimal(env.WELCOME_DEPLOY_BLOCK),
    issuer: account(env.VOUCHER_ISSUER_PRIVATE_KEY),
    operator: account(env.DEMO_OPERATOR_PRIVATE_KEY),
    grant: decimal(env.DEMO_ACTIVATION_GRANT_WEI) ?? parseEther("0.01"),
    vaultMinimum: decimal(env.WELCOME_VAULT_MIN_WEI),
    vaultFeeCap: decimal(env.WELCOME_VAULT_FEE_CAP_WEI),
    invites: (env.DEMO_INVITES ?? "").split(",").map((invite) => invite.trim())
      .filter((invite) => invite.length >= 16 && invite.length <= 128),
  };
}

export type Settings = ReturnType<typeof settings>;
export type Deployment = Settings & { rpcUrl: string; sponsor: Address; onboarding: Address; deployBlock: bigint; network: string };

export function deployment(config: Settings): Deployment | null {
  const { rpcUrl, sponsor, onboarding, deployBlock } = config;
  if (!rpcUrl || !sponsor || !onboarding || deployBlock === null || deployBlock > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return { ...config, rpcUrl, sponsor, onboarding, deployBlock, network: [ATLANTIC_CHAIN_ID, sponsor, onboarding, deployBlock].join(":") };
}

export function requireDeployment(config: Settings): Deployment {
  const deployed = deployment(config);
  if (!deployed) throw new ApiError(503, "setup_required", "The Atlantic deployment has not been configured.");
  return deployed;
}

export function publicSettings(config: Settings): AppConfig {
  return {
    configured: deployment(config) !== null,
    chainId: ATLANTIC_CHAIN_ID,
    rpcUrl: ATLANTIC_RPC,
    explorerUrl: ATLANTIC_EXPLORER,
    sponsor: config.sponsor,
    onboarding: config.onboarding,
    registry: config.registry,
    funder: config.operator?.address ?? null,
  };
}

export function context() {
  const config = settings();
  return { config, db: database(config.dbPath) };
}
