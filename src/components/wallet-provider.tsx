"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { formatUnits, getAddress, numberToHex, type Address, type EIP1193Provider, type Hex, type PrivateKeyAccount } from "viem";
import { ATLANTIC_CHAIN_ID, ATLANTIC_EXPLORER, ATLANTIC_RPC } from "../lib/network";
import type { AppConfig } from "../lib/model";

export type ConnectedWallet =
  | { kind: "local"; address: Address; signer: PrivateKeyAccount }
  | { kind: "browser"; address: Address; chainId: number };

type WalletContextValue = {
  wallet: ConnectedWallet | null;
  config: AppConfig | null;
  configError: string | null;
  connectLocal(signer: PrivateKeyAccount): void;
  connectBrowser(): Promise<void>;
  switchBrowserNetwork(): Promise<void>;
  disconnect(): void;
};

export class ApiError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

export async function api<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    cache: "no-store",
    signal,
    ...(body === undefined ? {} : {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = data && typeof data === "object"
      ? "message" in data ? data.message : "error" in data ? data.error : undefined
      : undefined;
    throw new ApiError(typeof detail === "string" ? detail : "The Atlantic service is unavailable. Try again.", response.status);
  }

  return data as T;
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

export async function signIn(address: Address, sign: (message: string) => Promise<Hex>) {
  const { message } = await api<{ message: string }>("/api/auth/challenge", { address });
  const signature = await sign(message);
  await api("/api/auth/session", { address, message, signature });
}

export function messageFor(error: unknown) {
  if (error instanceof ApiError) return error.message;
  if (error && typeof error === "object" && "code" in error && error.code === 4001) return "The request was declined in your wallet.";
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

  const connectBrowser = useCallback(async () => {
    const current = ++generation.current;
    const account = await getBrowserAccount(injectedProvider());
    if (current === generation.current) setWallet({ kind: "browser", ...account });
  }, []);

  const switchBrowserNetwork = useCallback(async () => {
    const current = generation.current;
    const provider = injectedProvider();
    await switchAtlantic(provider);
    const account = await getBrowserAccount(provider, false);
    if (current === generation.current) setWallet({ kind: "browser", ...account });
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
