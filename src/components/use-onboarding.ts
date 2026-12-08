"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { encodeFunctionData, isAddressEqual, type Address, type Hex } from "viem";
import { actionFunctions, onboardingAbi } from "../lib/contracts";
import type { ActionId, SponsorQuote, TransactionRecord, WalletStatus } from "../lib/model";
import { parseNativeFields, signSponsoredTransaction } from "../lib/native";
import { ATLANTIC_CHAIN_ID } from "../lib/network";
import { api, messageFor, signIn, useWallet } from "./wallet-provider";

type WalletSnapshot = {
  address: Address;
  status?: WalletStatus;
  error?: string;
};

type WalletOperation = {
  address: Address;
  label?: string;
  error?: string;
  pending?: TransactionRecord;
};

const regularRefreshMs = 12_000;
const pendingRefreshMs = 4_000;

export function useOnboarding() {
  const { wallet, config } = useWallet();
  const address = wallet?.address;
  const wrongNetwork = wallet?.kind === "browser" && wallet.chainId !== ATLANTIC_CHAIN_ID;
  const [snapshot, setSnapshot] = useState<WalletSnapshot>();
  const [operation, setOperation] = useState<WalletOperation>();
  const requestId = useRef(0);
  const operationId = useRef(0);
  const submissionLocked = useRef(false);
  const identity = useRef(address);
  const currentSnapshot = snapshot?.address === address && !wrongNetwork ? snapshot : undefined;
  const currentOperation = operation?.address === address && !wrongNetwork ? operation : undefined;
  const status = currentSnapshot?.status;
  const pending = currentOperation?.pending;
  const indexedHistory = status?.history ?? [];
  const history = pending && indexedHistory.every((record) => record.hash !== pending.hash)
    ? [pending, ...indexedHistory]
    : indexedHistory;

  useEffect(() => {
    identity.current = address;
    operationId.current++;
    submissionLocked.current = false;
  }, [address, wallet?.kind, wrongNetwork]);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!address || wrongNetwork) return;
    const next = ++requestId.current;
    try {
      const value = await api<WalletStatus>(`/api/wallet?address=${address}`, undefined, signal);
      if (next !== requestId.current || signal?.aborted) return;
      if (!isAddressEqual(address, value.address) || value.chainId !== ATLANTIC_CHAIN_ID) {
        setSnapshot({ address, error: "Atlantic returned an unexpected account or network." });
        return;
      }
      setSnapshot({ address, status: value });
    } catch (error) {
      if (next === requestId.current && !signal?.aborted) {
        setSnapshot({ address, error: messageFor(error) });
      }
    }
  }, [address, wrongNetwork]);

  useEffect(() => {
    if (!address || wrongNetwork) return;
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [address, wrongNetwork, refresh]);

  const inFlight = history.some((record) => record.status === "pending")
    || (!!status?.activation && !["complete", "failed", "sweep"].includes(status.activation.phase));
  useEffect(() => {
    if (!address || wrongNetwork) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const interval = inFlight ? pendingRefreshMs : regularRefreshMs;
    const poll = () => {
      timer = setTimeout(async () => {
        await refresh(controller.signal);
        if (!controller.signal.aborted) poll();
      }, interval);
    };
    poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [address, wrongNetwork, inFlight, refresh]);

  async function run(label: string, execute: (stillConnected: () => boolean) => Promise<TransactionRecord | void>) {
    if (!wallet || wallet.kind !== "local" || submissionLocked.current) return;
    const operationAddress = wallet.address;
    const current = ++operationId.current;
    submissionLocked.current = true;
    const stillConnected = () => identity.current === operationAddress && current === operationId.current;
    setOperation((previous) => ({
      address: operationAddress,
      label,
      pending: previous?.address === operationAddress ? previous.pending : undefined,
    }));
    try {
      await signIn(operationAddress, (message) => {
        if (!stillConnected()) throw new Error("Wallet disconnected.");
        return wallet.signer.signMessage({ message });
      });
      if (!stillConnected()) return;
      const submitted = await execute(stillConnected);
      if (stillConnected() && submitted) {
        setOperation({ address: operationAddress, pending: submitted });
      }
      if (stillConnected()) void refresh();
    } catch (error) {
      if (stillConnected()) {
        setOperation((previous) => ({ ...previous, address: operationAddress, label: undefined, error: messageFor(error) }));
      }
    } finally {
      if (stillConnected()) {
        submissionLocked.current = false;
        setOperation((previous) => previous?.address === operationAddress ? { ...previous, label: undefined } : previous);
      }
    }
  }

  async function enroll(invite: string) {
    await run("Preparing your wallet…", async (stillConnected) => {
      if (!stillConnected()) return;
      await api("/api/enroll", { invite });
    });
  }

  async function sweep() {
    if (!wallet || wallet.kind !== "local" || !status?.activation?.sweep || status.balanceWei === null) return;
    const quote = status.activation.sweep;
    await run("Signing activation transfer…", async (stillConnected) => {
      const balance = BigInt(status.balanceWei!);
      const gas = BigInt(quote.gas);
      const price = BigInt(quote.priceWei);
      const value = BigInt(quote.valueWei);
      if (!config?.funder || !isAddressEqual(quote.to, config.funder)
        || gas !== 21_000n || price <= 0n || value < 0n || value + gas * price !== balance
        || !Number.isSafeInteger(quote.nonce) || quote.nonce < 0) {
        throw new Error("Unexpected activation transfer.");
      }
      const raw = await wallet.signer.signTransaction({
        type: "eip1559", chainId: ATLANTIC_CHAIN_ID, nonce: quote.nonce, to: quote.to,
        value, gas, maxFeePerGas: price, maxPriorityFeePerGas: price,
      });
      if (stillConnected()) await api("/api/activation/sweep", { raw });
    });
  }

  async function sponsor(action: ActionId) {
    if (!wallet || wallet.kind !== "local" || !config?.onboarding || !config.sponsor
      || !status?.actions.some((entry) => entry.id === action && entry.eligible)
      || inFlight) return;
    const onboarding = config.onboarding;
    const payer = config.sponsor;
    await run("Preparing sponsored transaction…", async (stillConnected) => {
      const quote = await api<SponsorQuote>("/api/sponsor/prepare", { action });
      const fields = parseNativeFields(quote.transaction);
      const calldata = encodeFunctionData({ abi: onboardingAbi, functionName: actionFunctions[action].name });
      if (fields.chainId !== ATLANTIC_CHAIN_ID || !fields.to || !isAddressEqual(fields.to, onboarding)
        || !isAddressEqual(fields.payer, payer) || fields.value !== 0n || fields.data !== calldata
        || (fields.accessList?.length ?? 0) !== 0) {
        throw new Error("The sponsored quote did not match the chosen action.");
      }
      if (!stillConnected()) return;
      const raw = await signSponsoredTransaction(fields, wallet.signer);
      if (!stillConnected()) return;
      const { hash } = await api<{ hash: Hex }>("/api/sponsor/broadcast", { raw });
      return { hash, action, wallet: wallet.address, payer: "unresolved", status: "pending", feeWei: null, blockNumber: null, timestamp: null };
    });
  }

  return { status, history, wrongNetwork, busy: currentOperation?.label, error: currentOperation?.error ?? currentSnapshot?.error, enroll, sweep, sponsor, refresh, inFlight };
}
