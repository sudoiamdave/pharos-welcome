import { getAddress, isAddress, isHex, parseEther, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import manifest from "../../deployments/atlantic.json";
import type { AppConfig } from "../lib/model";
import { ATLANTIC_CHAIN_ID, ATLANTIC_EXPLORER, ATLANTIC_RPC, FAUCET_SPONSOR, SPONSOR_REGISTRY } from "../lib/network";
import { database, defaultDatabaseName, validDatabaseName } from "./db";
import { ApiError } from "./http";

function address(value?: string): Address | null {
  return value && isAddress(value) ? getAddress(value) : null;
}

function account(value?: string) {
  const key = value?.trim();
  if (!key || key.length !== 66 || !isHex(key, { strict: true })) return null;
  try {
    return privateKeyToAccount(key as Hex);
  } catch {
    return null;
  }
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
  const faucetWarmup = env.DEMO_FAUCET_WARMUP === "1";
  const onboarding = address(env.WELCOME_ONBOARDING_ADDRESS);
  const published: { onboarding: string; playground?: string } = manifest;
  const defaultPlayground = onboarding === address(published.onboarding) ? published.playground : undefined;
  return {
    origin: originUrl ? new URL(originUrl).origin : undefined,
    dbUri: env.MONGODB_URI?.trim(),
    dbName: env.MONGODB_DB?.trim() || defaultDatabaseName,
    rpcUrl: url(env.ATLANTIC_RPC_URL),
    sponsor: address(env.WELCOME_SPONSOR_ADDRESS),
    onboarding,
    playground: address(env.WELCOME_PLAYGROUND_ADDRESS ?? defaultPlayground),
    registry: address(env.WELCOME_REGISTRY_ADDRESS) ?? getAddress(SPONSOR_REGISTRY),
    deployBlock: decimal(env.WELCOME_DEPLOY_BLOCK),
    issuer: account(env.VOUCHER_ISSUER_PRIVATE_KEY),
    operator: account(env.DEMO_OPERATOR_PRIVATE_KEY),
    faucetWarmup,
    grant: decimal(env.DEMO_ACTIVATION_GRANT_WEI) ?? parseEther(faucetWarmup ? "0.001" : "0.01"),
    vaultMinimum: decimal(env.WELCOME_VAULT_MIN_WEI),
    vaultFeeCap: decimal(env.WELCOME_VAULT_FEE_CAP_WEI),
    invites: (env.DEMO_INVITES ?? "").split(",").map((invite) => invite.trim())
      .filter((invite) => invite.length >= 16 && invite.length <= 128),
  };
}

export type Settings = Omit<ReturnType<typeof settings>, "faucetWarmup" | "playground"> & {
  faucetWarmup?: boolean; playground?: Address | null;
};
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
    ...(config.faucetWarmup && config.playground ? { playground: config.playground } : {}),
    registry: config.registry,
    funder: config.operator?.address ?? null,
    sponsorshipMode: config.faucetWarmup ? "faucet-warmup" : "welcome",
    sponsorshipPayer: config.faucetWarmup ? FAUCET_SPONSOR : config.sponsor,
  };
}

async function configuredDatabase({ dbUri, dbName }: Settings) {
  const hosted = process.env.VERCEL === "1";
  const unavailable = () => new ApiError(503, "storage_unavailable", "Shared MongoDB storage is unavailable.");
  if (!dbUri || !validDatabaseName(dbName)) throw unavailable();
  try {
    if (!dbUri.startsWith("mongodb+srv://") && (hosted || !dbUri.startsWith("mongodb://"))) throw unavailable();
    if (hosted) {
      const options = new URL(dbUri).searchParams;
      for (const [key, value] of options) {
        const name = key.toLowerCase();
        if ((["tls", "ssl"].includes(name) && value.toLowerCase() !== "true") ||
            (["tlsinsecure", "tlsallowinvalidcertificates", "tlsallowinvalidhostnames"].includes(name) &&
             value.toLowerCase() !== "false")) throw unavailable();
      }
    }
    return await database(dbUri, dbName);
  } catch {
    throw unavailable();
  }
}

export async function context(config = settings()) {
  return { config, db: await configuredDatabase(config) };
}
