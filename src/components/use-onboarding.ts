"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isAddressEqual, keccak256, type Hex } from "viem";
import { actionFunctions, playgroundCall } from "../lib/contracts";
import type { ActionId, SponsorQuote, TransactionRecord, WalletStatus } from "../lib/model";
import { parseNativeFields, signSponsoredTransaction, type DigestSigner } from "../lib/native";
import { ATLANTIC_CHAIN_ID, FAUCET_SPONSOR } from "../lib/network";
import {
  ApiError, api, messageFor, sendBrowserTransaction, signBrowserDigest, signBrowserMessage, signIn, useWallet,
  type ConnectedWallet,
} from "./wallet-provider";

type WalletSnapshot = {
  wallet: ConnectedWallet;
  status?: WalletStatus;
  error?: string;
};

type WalletOperation = {
  wallet: ConnectedWallet;
  label?: string;
  error?: string;
  pending?: TransactionRecord;
  unconfirmedHash?: Hex;
};

const regularRefreshMs = 12_000;
const pendingRefreshMs = 4_000;

class UnconfirmedSubmission extends Error {
  constructor(readonly hash: Hex) {
    super("The submission could not be confirmed. Check wallet activity before trying again.");
  }
}

async function submitSponsored(raw: Hex): Promise<Hex> {
  const expectedHash = keccak256(raw);
  try {
    const { hash } = await api<{ hash: unknown }>("/api/sponsor/broadcast", { raw });
    if (typeof hash === "string" && hash.toLowerCase() === expectedHash) return expectedHash;
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408) throw error;
  }
  throw new UnconfirmedSubmission(expectedHash);
}

function digestSigner(wallet: ConnectedWallet): DigestSigner {
  return {
    address: wallet.address,
    sign: ({ hash }) => wallet.kind === "local"
      ? wallet.signer.sign({ hash })
      : signBrowserDigest(wallet.provider, wallet.address, hash),
  };
}

function messageSigner(wallet: ConnectedWallet) {
  return (message: string) => wallet.kind === "local"
    ? wallet.signer.signMessage({ message })
    : signBrowserMessage(wallet.provider, wallet.address, message);
}

export function useOnboarding() {
  const { wallet, config } = useWallet();
  const address = wallet?.address;
  const wrongNetwork = wallet?.kind === "browser" && wallet.chainId !== ATLANTIC_CHAIN_ID;
  const [snapshot, setSnapshot] = useState<WalletSnapshot>();
  const [operation, setOperation] = useState<WalletOperation>();
  const requestId = useRef(0);
  const operationId = useRef(0);
  const submissionLocked = useRef(false);
  const identity = useRef(wallet);
  const auth = useRef<AbortController | null>(null);
  const currentSnapshot = snapshot?.wallet === wallet && !wrongNetwork ? snapshot : undefined;
  const currentOperation = operation?.wallet === wallet && !wrongNetwork ? operation : undefined;
  const status = currentSnapshot?.status;
  const pending = currentOperation?.pending;
  const recoveringSubmission = !!currentOperation?.unconfirmedHash;
  const indexedHistory = status?.history ?? [];
  const history = pending && indexedHistory.every((record) => record.hash !== pending.hash)
    ? [pending, ...indexedHistory]
    : indexedHistory;

  useEffect(() => {
    identity.current = wallet;
    return () => {
      identity.current = null;
      operationId.current++;
      submissionLocked.current = false;
      auth.current?.abort();
    };
  }, [wallet]);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!wallet || !address || wrongNetwork) return;
    const next = ++requestId.current;
    try {
      const value = await api<WalletStatus>(`/api/wallet?address=${address}`, undefined, signal);
      if (next !== requestId.current || signal?.aborted) return;
      if (!isAddressEqual(address, value.address) || value.chainId !== ATLANTIC_CHAIN_ID) {
        setSnapshot({ wallet, error: "Atlantic returned an unexpected account or network." });
        return;
      }
      const records = value.history.filter((record) => isAddressEqual(address, record.wallet));
      setSnapshot({ wallet, status: { ...value, history: records } });
      setOperation((previous) => previous?.wallet === wallet && previous.unconfirmedHash
        && records.some((record) => typeof record.hash === "string" && record.hash.toLowerCase() === previous.unconfirmedHash)
        ? { ...previous, error: undefined, unconfirmedHash: undefined } : previous);
    } catch (error) {
      if (next === requestId.current && !signal?.aborted) {
        setSnapshot((previous) => ({ wallet, status: previous?.wallet === wallet ? previous.status : undefined, error: messageFor(error) }));
      }
    }
  }, [wallet, address, wrongNetwork]);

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
    const interval = inFlight || recoveringSubmission ? pendingRefreshMs : regularRefreshMs;
    const poll = () => {
      timer = setTimeout(async () => {
        await refresh(controller.signal);
        if (!controller.signal.aborted) poll();
      }, interval);
    };
    poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [address, wrongNetwork, inFlight, recoveringSubmission, refresh]);

  async function run(label: string, execute: (stillConnected: () => boolean) => Promise<TransactionRecord | void>) {
    if (!wallet || submissionLocked.current) return;
    const current = ++operationId.current;
    submissionLocked.current = true;
    auth.current?.abort();
    const controller = new AbortController();
    auth.current = controller;
    const stillConnected = () => identity.current === wallet && current === operationId.current;
    setOperation((previous) => ({
      wallet,
      label,
      pending: previous?.wallet === wallet ? previous.pending : undefined,
    }));
    try {
      await signIn(wallet.address, (message) => {
        if (!stillConnected()) throw new Error("Wallet disconnected.");
        return messageSigner(wallet)(message);
      }, controller.signal);
      if (!stillConnected()) return;
      const submitted = await execute(stillConnected);
      if (stillConnected() && submitted) {
        setOperation({ wallet, pending: submitted });
      }
      if (stillConnected()) await refresh();
    } catch (error) {
      if (stillConnected()) {
        const unconfirmed = error instanceof UnconfirmedSubmission ? error : undefined;
        setOperation((previous) => ({
          ...previous,
          wallet,
          label: unconfirmed ? "Checking wallet activity…" : undefined,
          error: unconfirmed?.message ?? messageFor(error),
          unconfirmedHash: unconfirmed?.hash,
        }));
        if (unconfirmed) await refresh();
      }
    } finally {
      if (stillConnected()) {
        submissionLocked.current = false;
        setOperation((previous) => previous?.wallet === wallet ? { ...previous, label: undefined } : previous);
      }
      if (auth.current === controller) auth.current = null;
    }
  }

  async function enroll(invite?: string) {
    await run("Preparing your wallet…", async (stillConnected) => {
      if (!stillConnected()) return;
      await api("/api/enroll", invite === undefined ? {} : { invite });
    });
  }

  async function sweep() {
    if (!wallet || currentSnapshot?.error || status?.activation?.phase !== "sweep"
      || !status.activation.sweep || status.balanceWei === null) return;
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
      if (wallet.kind === "local") {
        const raw = await wallet.signer.signTransaction({
          type: "eip1559", chainId: ATLANTIC_CHAIN_ID, nonce: quote.nonce, to: quote.to,
          value, gas, maxFeePerGas: price, maxPriorityFeePerGas: price,
        });
        if (stillConnected()) await api("/api/activation/sweep", { raw });
      } else {
        const hash = await sendBrowserTransaction(wallet.provider, wallet.address, {
          nonce: quote.nonce, to: quote.to, value, gas, maxFeePerGas: price, maxPriorityFeePerGas: price,
        });
        if (stillConnected()) await api("/api/activation/sweep", { hash });
      }
    });
  }

  async function sponsor(action: ActionId) {
    const payer = config?.sponsorshipPayer ?? config?.sponsor;
    const warmup = config?.sponsorshipMode === "faucet-warmup";
    const test = action === "runTest";
    const target = test ? config?.playground : config?.onboarding;
    if (!wallet || !config?.configured || !target || !payer
      || (warmup ? (action !== "register" && !test) || !isAddressEqual(payer, FAUCET_SPONSOR)
        : test || !config.sponsor || !isAddressEqual(payer, config.sponsor))
      || currentSnapshot?.error || status?.eligibility !== "eligible" || (test && (!status.registered || !status.playground?.remaining))
      || !status.actions.some((entry) => entry.id === action && entry.eligible)
      || inFlight) return;
    const calldata = test ? playgroundCall.selector : actionFunctions[action].selector;
    await run("Preparing sponsored transaction…", async (stillConnected) => {
      const quote = await api<SponsorQuote>("/api/sponsor/prepare", { action });
      const fields = parseNativeFields(quote.transaction);
      if (fields.chainId !== ATLANTIC_CHAIN_ID || !isAddressEqual(fields.to, target)
        || !isAddressEqual(fields.payer, payer) || fields.value !== 0n || fields.data !== calldata
        || (warmup && fields.payerData !== "0x") || (fields.accessList?.length ?? 0) !== 0) {
        throw new Error("The sponsored quote did not match the chosen action.");
      }
      if (!stillConnected()) return;
      const raw = await signSponsoredTransaction(fields, digestSigner(wallet));
      if (!stillConnected()) return;
      const hash = await submitSponsored(raw);
      return { hash, action, wallet: wallet.address, payer: "unresolved", status: "pending", feeWei: null, blockNumber: null, timestamp: null };
    });
  }

  return {
    status, history, wrongNetwork, busy: currentOperation?.label, readError: currentSnapshot?.error,
    error: currentOperation?.error ?? currentSnapshot?.error,
    submitted: pending ? history.find((record) => record.hash === pending.hash) : undefined,
    enroll, sweep, sponsor, refresh, inFlight,
  };
}
