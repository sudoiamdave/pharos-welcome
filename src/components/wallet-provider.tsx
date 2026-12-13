"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  formatUnits, getAddress, isAddressEqual, numberToHex, parseSignature, recoverAddress, stringToHex,
  type Address, type EIP1193Provider, type Hex, type PrivateKeyAccount,
} from "viem";
import {
  assembleBrowserTransfer, browserTransferSigningHash, type BrowserTransfer,
} from "../lib/browser-transaction";
import { ATLANTIC_CHAIN_ID, ATLANTIC_EXPLORER, ATLANTIC_RPC } from "../lib/network";
import type { AppConfig } from "../lib/model";

export type ConnectedWallet =
  | { kind: "local"; address: Address; signer: PrivateKeyAccount }
  | { kind: "browser"; address: Address; chainId: number; provider: EIP1193Provider };

type WalletContextValue = {
  wallet: ConnectedWallet | null;
  config: AppConfig | null;
  configError: string | null;
  connectLocal(signer: PrivateKeyAccount): void;
  connectBrowser(stillRequested: () => boolean): Promise<boolean>;
  switchBrowserNetwork(): Promise<void>;
  disconnect(): void;
};

export class ApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string) {
    super(message);
  }
}

export class WalletCapabilityError extends Error {}

function rejectableMessage(error: unknown) {
  return error && typeof error === "object" && "code" in error && error.code === 4001;
}

function unsupportedMethod(error: unknown) {
  return error && typeof error === "object" && "code" in error && (error.code === 4200 || error.code === -32601);
}

function invalidParams(error: unknown) {
  return error && typeof error === "object" && "code" in error && error.code === -32602;
}

export async function signBrowserMessage(provider: EIP1193Provider, address: Address, message: string): Promise<Hex> {
  const signature = await provider.request({
    method: "personal_sign",
    params: [stringToHex(message), address],
  });
  if (typeof signature !== "string" || !/^0x[\da-f]{130}$/i.test(signature)) {
    throw new Error("The browser wallet returned an invalid message signature.");
  }
  return signature as Hex;
}

export async function signBrowserDigest(provider: EIP1193Provider, address: Address, hash: Hex): Promise<Hex> {
  const unsupported = () => new WalletCapabilityError(
    "This wallet does not expose raw digest signing. Pharos 0x53 transactions need a raw secp256k1 signature, not a prefixed message signature.",
  );
  let signature: unknown;
  try {
    signature = await provider.request({ method: "eth_sign", params: [address, hash] });
  } catch (error) {
    if (rejectableMessage(error)) throw error;
    if (invalidParams(error)) {
      try {
        signature = await provider.request({ method: "eth_sign", params: [hash, address] });
      } catch (retry) {
        if (rejectableMessage(retry)) throw retry;
        throw unsupported();
      }
    }
    if (unsupportedMethod(error)) throw unsupported();
    throw error;
  }
  if (typeof signature !== "string" || !/^0x[\da-f]{130}$/i.test(signature)) {
    throw new WalletCapabilityError("The browser wallet did not return a usable Pharos digest signature.");
  }
  try {
    const recovered = await recoverAddress({ hash, signature: parseSignature(signature as Hex) });
    if (!isAddressEqual(recovered, address)) throw new Error("Signer mismatch");
  } catch {
    throw new WalletCapabilityError(
      "This wallet signed a prefixed message instead of the raw Pharos digest. Use a wallet that supports raw digest signing, or import this address through an encrypted keyfile.",
    );
  }
  return signature as Hex;
}

export async function signBrowserTransaction(
  provider: EIP1193Provider, address: Address, transfer: BrowserTransfer,
): Promise<Hex> {
  const signature = parseSignature(await signBrowserDigest(provider, address, browserTransferSigningHash(transfer)));
  return assembleBrowserTransfer(transfer, signature, address);
}

const authPaths = new Set(["/api/auth/challenge", "/api/auth/logout", "/api/auth/session"]);
let authTail: Promise<void> = Promise.resolve();

async function serializedAuth<T>(signal: AbortSignal | undefined, task: () => Promise<T>) {
  const previous = authTail;
  let release!: () => void;
  authTail = new Promise<void>((resolve) => { release = resolve; });
  try {
    await previous;
    signal?.throwIfAborted();
    return await task();
  } finally {
    release();
  }
}

export async function api<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const execute = async () => {
    const deadline = new AbortController();
    const timeout = setTimeout(() => deadline.abort(), 35_000);
    const requestSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
    try {
      const response = await fetch(path, {
        cache: "no-store",
        signal: requestSignal,
        ...(body === undefined ? {} : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      });
      const data: unknown = await response.json().catch(() => undefined);
      requestSignal.throwIfAborted();
      const payload = data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : undefined;
      if (!response.ok) {
        const detail = payload?.message ?? payload?.error;
        const code = typeof payload?.code === "string" ? payload.code : undefined;
        throw new ApiError(typeof detail === "string" ? detail : "The Atlantic service is unavailable. Try again.", response.status, code);
      }
      if (!payload) throw new ApiError("Pharos Welcome returned an invalid response. Try again.", response.status, "invalid_response");
      return payload as T;
    } catch (error) {
      signal?.throwIfAborted();
      if (deadline.signal.aborted) throw new ApiError("Pharos Welcome took too long to respond. Try again.", 0, "request_timeout");
      if (error instanceof ApiError) throw error;
      throw new ApiError("Could not reach Pharos Welcome. Check your connection and try again.", 0, "network_error");
    } finally {
      clearTimeout(timeout);
    }
  };
  return authPaths.has(path) ? serializedAuth(signal, execute) : execute();
}

export function injectedProvider(): EIP1193Provider {
  const provider = (window as Window & { ethereum?: EIP1193Provider }).ethereum;
  if (!provider) throw new Error("Open Pharos Welcome in a browser with an Ethereum wallet extension.");
  return provider;
}

export async function getBrowserAccount(provider: EIP1193Provider, requestAccess = true) {
  const accounts = await provider.request({ method: requestAccess ? "eth_requestAccounts" : "eth_accounts" });
  if (accounts.length < 1) throw new Error("Choose an account in your browser wallet.");
  const chainId = Number(await provider.request({ method: "eth_chainId" }));
  return { address: getAddress(accounts[0]), chainId };
}

export async function switchAtlantic(provider: EIP1193Provider) {
  const chainId = numberToHex(ATLANTIC_CHAIN_ID);
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  } catch (error) {
    if (!error || typeof error !== "object" || !("code" in error) || error.code !== 4902) throw error;
    await provider.request({
      method: "wallet_addEthereumChain",
      params: [{
        chainId,
        chainName: "Pharos Atlantic Testnet",
        rpcUrls: [ATLANTIC_RPC],
        blockExplorerUrls: [ATLANTIC_EXPLORER],
        nativeCurrency: { decimals: 18, name: "PHRS", symbol: "PHRS" },
      }],
    });
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  }
}

export async function signIn(address: Address, sign: (message: string) => Promise<Hex>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { message } = await api<{ message: string }>("/api/auth/challenge", { address }, signal);
  signal?.throwIfAborted();
  const signature = await sign(message);
  signal?.throwIfAborted();
  await api("/api/auth/session", { address, message, signature }, signal);
}

function nestedRecord(value: unknown, depth = 0): Record<string, unknown> | undefined {
  if (depth > 4 || !value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (record.code === 4001) return record;
  const data = record.data;
  if (data && typeof data === "object" && (data as Record<string, unknown>).code === 4001) {
    return data as Record<string, unknown>;
  }
  return nestedRecord(record.cause, depth + 1);
}

function walletMessage(error: unknown, depth = 0): string | undefined {
  if (depth > 4 || !error || typeof error !== "object") return undefined;
  const record = error as Record<string, unknown>;
  const data = record.data;
  if (data && typeof data === "object") {
    const message = (data as Record<string, unknown>).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  for (const key of ["shortMessage", "message"]) {
    const message = record[key];
    if (typeof message === "string" && message.trim()) return message;
  }
  return walletMessage(record.cause, depth + 1);
}

export function messageFor(error: unknown) {
  if (error instanceof ApiError) return error.message;
  if (error instanceof WalletCapabilityError) return error.message;
  const rejected = nestedRecord(error);
  if (rejected) return "The request was declined in your wallet.";
  const detail = walletMessage(error);
  if (detail && /user (?:rejected|denied|cancell?ed)/i.test(detail)) return "The request was declined in your wallet.";
  if (detail) return detail.length > 240 ? `${detail.slice(0, 237)}…` : detail;
  return "This step could not complete. Check your wallet and try again.";
}

export function shortAddress(value: string) {
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

export function phrs(value: string | null, digits = 7) {
  if (value === null) return "—";
  const [whole, fraction = ""] = formatUnits(BigInt(value), 18).split(".");
  const trimmed = fraction.slice(0, digits).replace(/0+$/, "");
  if (!trimmed && whole === "0" && BigInt(value) !== 0n) return `< ${formatUnits(1n, digits)}`;
  return trimmed ? `${whole}.${trimmed}` : whole;
}

const WalletContext = createContext<WalletContextValue | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const generation = useRef(0);

  useEffect(() => {
    const request = new AbortController();
    let retry: number | undefined;
    let delay = 1_000;

    async function loadConfig() {
      try {
        const deployment = await api<AppConfig>("/api/config", undefined, request.signal);
        if (request.signal.aborted) return;
        setConfig(deployment);
        setConfigError(null);
      } catch {
        if (request.signal.aborted) return;
        setConfigError("Unable to load the Atlantic deployment.");
        retry = window.setTimeout(() => void loadConfig(), delay);
        delay = Math.min(delay * 2, 15_000);
      }
    }

    void loadConfig();
    return () => {
      request.abort();
      window.clearTimeout(retry);
    };
  }, []);

  const connectLocal = useCallback((signer: PrivateKeyAccount) => {
    generation.current++;
    setWallet({ kind: "local", address: signer.address, signer });
  }, []);

  const connectBrowser = useCallback(async (stillRequested: () => boolean) => {
    const current = ++generation.current;
    const provider = injectedProvider();
    const account = await getBrowserAccount(provider);
    if (current !== generation.current || !stillRequested()) return false;
    setWallet({ kind: "browser", ...account, provider });
    return true;
  }, []);

  const switchBrowserNetwork = useCallback(async () => {
    const current = generation.current;
    const provider = injectedProvider();
    await switchAtlantic(provider);
    const account = await getBrowserAccount(provider, false);
    if (current === generation.current) setWallet({ kind: "browser", ...account, provider });
  }, []);

  const disconnect = useCallback(() => {
    generation.current++;
    setWallet(null);
    void api("/api/auth/logout", {}).catch(() => undefined);
  }, []);

  const watching = wallet?.kind === "browser";
  useEffect(() => {
    if (!watching) return;
    const provider = injectedProvider();
    const onAccounts = (accounts: string[]) => {
      setWallet((previous) => previous?.kind === "browser" && accounts.length
        ? { ...previous, address: getAddress(accounts[0]) }
        : null);
    };
    const onChain = (chain: string) => {
      setWallet((previous) => previous?.kind === "browser" ? { ...previous, chainId: Number(chain) } : previous);
    };
    provider.on?.("accountsChanged", onAccounts);
    provider.on?.("chainChanged", onChain);
    return () => {
      provider.removeListener?.("accountsChanged", onAccounts);
      provider.removeListener?.("chainChanged", onChain);
    };
  }, [watching]);

  return (
    <WalletContext.Provider value={{ config, configError, wallet, connectLocal, connectBrowser, switchBrowserNetwork, disconnect }}>
      {children}
    </WalletContext.Provider>
  );
}

export function useWallet() {
  const value = useContext(WalletContext);
  if (!value) throw new Error("WalletProvider is missing.");
  return value;
}
