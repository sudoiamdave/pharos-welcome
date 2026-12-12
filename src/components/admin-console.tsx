"use client";

import { Activity, ArrowUpRight, CircleAlert, Database, LogOut, RefreshCw, ShieldCheck, WalletCards } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPublicClient, createWalletClient, custom, http, isAddressEqual, type Address, type Hex } from "viem";
import { registryAbi, sponsorAbi } from "../lib/contracts";
import type { AdminData } from "../lib/model";
import { atlantic, ATLANTIC_CHAIN_ID, ATLANTIC_EXPLORER } from "../lib/network";
import { ActivityTable, TransactionLink } from "./activity";
import { PolicyControls, type PolicyChange } from "./policy-controls";
import { PolicyReview } from "./policy-review";
import { ReceiptDrawer } from "./receipt-drawer";
import { ApiError, api, getBrowserAccount, injectedProvider, messageFor, phrs, shortAddress, signIn, switchAtlantic, useWallet } from "./wallet-provider";

type BrowserAccount = { address: Address; chainId: number };
type PendingWrite = { hash: Hex; state: "pending"; onConfirmed?: () => void };
type WriteFeedback = PendingWrite | { hash: Hex; state: "confirmed" | "failed" | "cancelled" | "replaced" };
type Review = { change: PolicyChange; onConfirmed?: () => void };

function Analytics({ data, explorer, onInspect }: { data: AdminData; explorer: string; onInspect(hash: Hex): void }) {
  const peak = data.spending.reduce((max, point) => BigInt(point.spendWei) > max ? BigInt(point.spendWei) : max, 0n);
  return (
    <>
      <dl className="admin-metrics">
        <div><dt>Approved sponsored calls</dt><dd>{data.approvedCount.toLocaleString()}</dd></div>
        <div><dt>Verified sponsor spend</dt><dd>{phrs(data.verifiedSpendWei, 12)} <span>PHRS</span></dd></div>
        <div><dt>Onboarded wallets</dt><dd>{data.onboardedWallets.toLocaleString()}</dd></div>
        <div><dt>Awaiting fee attribution</dt><dd>{data.unresolvedCount.toLocaleString()}</dd></div>
      </dl>
      <div className="admin-analytics-grid">
        <section className="panel spending-panel" aria-labelledby="spending-title">
          <div className="section-heading"><span className="action-icon"><Activity size={19} aria-hidden="true" /></span><h2 id="spending-title">Sponsorship expenditure</h2></div>
          <p className="muted">Settled fees by day in PHRS.</p>
          {data.spending.length > 0 ? (
            <ul className="spending-chart">
              {data.spending.slice(-14).map((point) => (
                <li key={point.date} title={`${point.date}: ${phrs(point.spendWei, 12)} PHRS across ${point.count} transactions`}>
                  <span className="chart-value">{phrs(point.spendWei, 8)}</span>
                  <span className="chart-track"><span style={{ height: `${peak > 0n ? Number(BigInt(point.spendWei) * 100n / peak) : 0}%` }} /></span>
                  <time dateTime={point.date}>{point.date.slice(5)}</time>
                </li>
              ))}
            </ul>
          ) : <p className="empty-mini">Verified spend will appear after the first reconciled settlement.</p>}
        </section>
        <section className="panel outcomes-panel" aria-labelledby="outcomes-title">
          <div className="section-heading"><span className="action-icon"><Database size={19} aria-hidden="true" /></span><h2 id="outcomes-title">Transaction outcomes</h2></div>
          <dl className="outcome-list">
            <div><dt>Successful sponsored actions</dt><dd>{data.confirmedSucceeded}</dd></div>
            <div><dt>Sponsor-approved failures</dt><dd>{data.confirmedFailed}</dd></div>
            <div><dt>Sender-paid failures</dt><dd>{data.senderPaidFailed}</dd></div>
            <div><dt>Awaiting fee reconciliation</dt><dd>{data.unresolvedCount}</dd></div>
          </dl>
        </section>
      </div>
      <section className="panel history-panel" aria-labelledby="admin-wallets">
        <div className="history-head"><div><h2 id="admin-wallets">Wallet usage</h2><p>Usage observed in finalized transactions.</p></div></div>
        {data.wallets.length ? (
          <div className="table-scroll">
            <table className="data-table">
              <thead><tr><th scope="col">Wallet</th><th scope="col">Sponsored</th><th scope="col">Successful</th><th scope="col">Failed</th><th scope="col">Verified spend</th></tr></thead>
              <tbody>{data.wallets.map((wallet) => (
                <tr key={wallet.address}>
                  <td><a className="transaction-link" href={`${explorer.replace(/\/$/, "")}/address/${wallet.address}`} target="_blank" rel="noreferrer"><code title={wallet.address}>{shortAddress(wallet.address)}</code><ArrowUpRight size={13} aria-hidden="true" /></a></td>
                  <td>{wallet.sponsored}</td><td>{wallet.succeeded}</td><td>{wallet.failed}</td><td>{phrs(wallet.spendWei, 12)} PHRS</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p className="empty-mini">Wallet usage will appear after confirmed sponsorship activity.</p>}
      </section>
      <section className="panel history-panel" aria-labelledby="admin-activity">
        <div className="history-head"><div><h2 id="admin-activity">Sponsor activity</h2><p>Inspect receipts and fee attribution.</p></div></div>
        <ActivityTable history={data.history} explorer={explorer} includeWallet onInspect={onInspect} />
      </section>
    </>
  );
}

export function AdminConsole() {
  const { config, configError, disconnect } = useWallet();
  const [browser, setBrowser] = useState<BrowserAccount>();
  const [data, setData] = useState<AdminData>();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const [refreshError, setRefreshError] = useState<string>();
  const [write, setWrite] = useState<WriteFeedback>();
  const [review, setReview] = useState<Review>();
  const [receiptHash, setReceiptHash] = useState<Hex>();
  const generation = useRef(0);
  const refreshId = useRef(0);
  const working = useRef(false);
  const requestedSwitch = useRef(false);
  const receiptWait = useRef<AbortController | null>(null);
  const authWait = useRef<AbortController | null>(null);
  const connectButton = useRef<HTMLButtonElement>(null);
  const restoreConnectFocus = useRef(false);
  const explorer = config?.explorerUrl ?? ATLANTIC_EXPLORER;
  const wrongNetwork = !!browser && browser.chainId !== ATLANTIC_CHAIN_ID;
  const connected = !!browser;
  const signedIn = !!data;
  const feedback = error ?? refreshError;
  const receipt = data?.history.find((record) => record.hash === receiptHash);
  const pendingWrite = write?.state === "pending" ? write : undefined;

  useEffect(() => () => {
    generation.current++;
    receiptWait.current?.abort();
    authWait.current?.abort();
  }, []);

  useEffect(() => {
    if (!data && restoreConnectFocus.current) {
      restoreConnectFocus.current = false;
      connectButton.current?.focus();
    }
  }, [data]);

  const verify = async (switchNetwork = false) => {
    if (!config?.configured || working.current) return;
    const operation = ++generation.current;
    authWait.current?.abort();
    const auth = new AbortController();
    authWait.current = auth;
    working.current = true;
    setBusy("Connecting owner wallet…");
    setError(undefined);
    setRefreshError(undefined);
    try {
      const provider = injectedProvider();
      if (switchNetwork) {
        requestedSwitch.current = true;
        try { await switchAtlantic(provider); }
        finally { requestedSwitch.current = false; }
      }
      const account = await getBrowserAccount(provider, !switchNetwork);
      if (generation.current !== operation) return;
      setBrowser(account);
      if (account.chainId !== ATLANTIC_CHAIN_ID) return;
      const client = createWalletClient({ account: account.address, chain: atlantic, transport: custom(provider) });
      await signIn(account.address, (message) => client.signMessage({ message }), auth.signal);
      const dashboard = await api<AdminData>("/api/admin", undefined, auth.signal);
      const currentAccount = await getBrowserAccount(provider, false);
      if (generation.current !== operation) return;
      if (currentAccount.chainId !== ATLANTIC_CHAIN_ID || !isAddressEqual(account.address, currentAccount.address)) {
        setBrowser(currentAccount);
        setError("The wallet changed. Connect the sponsor owner to continue.");
        return;
      }
      if (!isAddressEqual(dashboard.owner, account.address) || !config.sponsor || !isAddressEqual(dashboard.sponsor, config.sponsor)) {
        setError("Connect the owner of this Atlantic sponsor.");
        return;
      }
      setData(dashboard);
    } catch (cause) {
      if (generation.current === operation) setError(cause instanceof Error && cause.message.includes("extension") ? cause.message : messageFor(cause));
    } finally {
      if (generation.current === operation) { setBusy(undefined); working.current = false; }
      if (authWait.current === auth) authWait.current = null;
    }
  };

  const refresh = useCallback(async (account: BrowserAccount, signal?: AbortSignal) => {
    const ownerGeneration = generation.current;
    const request = ++refreshId.current;
    const current = () => generation.current === ownerGeneration && refreshId.current === request && !signal?.aborted;
    try {
      const dashboard = await api<AdminData>("/api/admin", undefined, signal);
      if (!current()) return;
      if (!isAddressEqual(dashboard.owner, account.address) || !config?.sponsor || !isAddressEqual(dashboard.sponsor, config.sponsor)) {
        throw new ApiError("Connect the owner of this Atlantic sponsor.", 403);
      }
      setData(dashboard);
      setRefreshError(undefined);
    } catch (cause) {
      if (current()) {
        if (cause instanceof ApiError && [401, 403].includes(cause.status)) {
          setData(undefined);
          setReview(undefined);
          setReceiptHash(undefined);
        }
        setRefreshError(messageFor(cause));
      }
    }
  }, [config?.sponsor]);

  const resetOwner = useCallback((reason?: string) => {
    generation.current++;
    receiptWait.current?.abort();
    authWait.current?.abort();
    working.current = false;
    setBusy(undefined);
    setData(undefined);
    setWrite(undefined);
    setReview(undefined);
    setReceiptHash(undefined);
    setBrowser(undefined);
    setError(reason);
    setRefreshError(undefined);
  }, []);

  useEffect(() => {
    if (!connected) return;
    const provider = injectedProvider();
    const invalidate = () => resetOwner("The wallet changed. Connect the sponsor owner to continue.");
    const handleChain = (chain: string) => {
      if (requestedSwitch.current && Number(chain) === ATLANTIC_CHAIN_ID) return;
      invalidate();
    };
    provider.on?.("accountsChanged", invalidate);
    provider.on?.("chainChanged", handleChain);
    return () => {
      provider.removeListener?.("accountsChanged", invalidate);
      provider.removeListener?.("chainChanged", handleChain);
    };
  }, [connected, resetOwner]);

  useEffect(() => {
    if (!signedIn || !browser) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = () => {
      timer = setTimeout(async () => {
        await refresh(browser, controller.signal);
        if (!controller.signal.aborted) poll();
      }, 30_000);
    };
    poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [signedIn, browser, refresh]);

  function signOut() {
    restoreConnectFocus.current = true;
    resetOwner();
    disconnect();
  }

  async function readPolicyReceipt(pending: PendingWrite, account: BrowserAccount, rpcUrl: string, operation: number) {
    const controller = new AbortController();
    receiptWait.current = controller;
    let replacement: "cancelled" | "replaced" | undefined;
    try {
      const reading = createPublicClient({ chain: atlantic, transport: http(rpcUrl) });
      const receipt = await reading.waitForTransactionReceipt({
        hash: pending.hash, timeout: 50_000, signal: controller.signal,
        onReplaced: ({ reason }) => { if (reason !== "repriced") replacement = reason; },
      });
      if (generation.current !== operation) return;
      const state = replacement ?? (receipt.status === "success" ? "confirmed" : "failed");
      setWrite({ hash: replacement ? pending.hash : receipt.transactionHash, state });
      if (state === "confirmed") pending.onConfirmed?.();
      await refresh(account);
    } catch {
      if (generation.current === operation) setError("Atlantic hasn’t confirmed this transaction yet. Check its status again.");
    } finally {
      if (receiptWait.current === controller) receiptWait.current = null;
    }
  }

  async function runPolicyTask(label: string, run: (operation: number) => Promise<void>) {
    if (working.current) return;
    const operation = ++generation.current;
    working.current = true;
    setBusy(label);
    setError(undefined);
    try {
      await run(operation);
    } catch (cause) {
      if (generation.current === operation) setError(messageFor(cause));
    } finally {
      if (generation.current === operation) { setBusy(undefined); working.current = false; }
    }
  }

  function apply(change: PolicyChange, onConfirmed?: () => void) {
    if (!browser || !data || !config?.sponsor || wrongNetwork || pendingWrite) return;
    void runPolicyTask("Approve the policy transaction in your wallet.", async (operation) => {
      setWrite(undefined);
      const provider = injectedProvider();
      const account = await getBrowserAccount(provider, false);
      if (generation.current !== operation) return;
      if (account.chainId !== ATLANTIC_CHAIN_ID || !isAddressEqual(account.address, browser.address) || !isAddressEqual(account.address, data.owner)) {
        setData(undefined);
        setBrowser(account);
        setError("Connect the sponsor owner on Atlantic to make changes.");
        return;
      }
      const client = createWalletClient({ account: account.address, chain: atlantic, transport: custom(provider) });
      const base = { address: data.sponsor, abi: sponsorAbi } as const;
      let hash: Hex;
      switch (change.method) {
        case "pause": hash = await client.writeContract({ ...base, functionName: "setPaused", args: [change.paused] }); break;
        case "rule": hash = await client.writeContract({ ...base, functionName: "setRule", args: [change.target, change.selector, change.gas, change.price, change.enabled] }); break;
        case "grant": hash = await client.writeContract({ ...base, functionName: "grantQuota", args: [change.wallet, change.attempts, change.allocation] }); break;
        case "wallet": hash = await client.writeContract({ ...base, functionName: "setWalletEnabled", args: [change.wallet, change.enabled] }); break;
        case "budgets": hash = await client.writeContract({ ...base, functionName: "setBudgets", args: [change.global, change.demo] }); break;
        case "fee": hash = await client.writeContract({ ...base, functionName: "setRegistryGasPrice", args: [change.price] }); break;
        case "fund": hash = await client.writeContract({ address: config.registry, abi: registryAbi, functionName: "lockFor", args: [data.sponsor], value: change.amount }); break;
      }
      if (generation.current !== operation) return;
      const pending: PendingWrite = { hash, state: "pending", onConfirmed };
      setWrite(pending);
      setBusy("Waiting for Atlantic confirmation…");
      await readPolicyReceipt(pending, browser, config.rpcUrl, operation);
    });
  }

  function checkPolicyStatus() {
    if (!pendingWrite || !browser || !config || wrongNetwork) return;
    void runPolicyTask("Checking Atlantic for a receipt…", (operation) => readPolicyReceipt(pendingWrite, browser, config.rpcUrl, operation));
  }

  function confirmReview() {
    if (!review) return;
    const { change, onConfirmed } = review;
    setReview(undefined);
    apply(change, onConfirmed);
  }

  return (
    <div className="admin-page">
      <header className="admin-heading">
        <div>
          <p className="network-label"><ShieldCheck size={16} aria-hidden="true" /> Atlantic Testnet</p>
          <h1>Sponsor console</h1>
          <p>Manage sponsorship policy and audit fees settled on Atlantic.</p>
        </div>
        {data && <div className="receipt-actions">
          <button className="button button-secondary button-small" type="button" onClick={() => browser && void refresh(browser)}><RefreshCw size={15} aria-hidden="true" /> Refresh data</button>
          <button className="text-button" type="button" onClick={signOut}><LogOut size={15} aria-hidden="true" /> Sign out</button>
        </div>}
      </header>
      {!data ? (
        <section className="panel admin-connect">
          <span className="action-icon"><WalletCards size={24} aria-hidden="true" /></span>
          <h2>Owner access</h2>
          <p>Connect the browser wallet that owns the Atlantic sponsor to view analytics and manage its policy.</p>
          {(configError || (config && !config.configured)) && <p className="notice"><CircleAlert size={16} aria-hidden="true" /> {configError ?? "Set up the Atlantic sponsor deployment to enable the console."}</p>}
          {wrongNetwork && <p className="notice" role="status"><CircleAlert size={16} aria-hidden="true" /> The owner wallet is on the wrong network.</p>}
          <button ref={connectButton} className="button button-primary" type="button" onClick={() => void verify(wrongNetwork)} disabled={!!busy || !config?.configured}>
            {busy ?? (wrongNetwork ? "Switch to Atlantic" : "Connect owner wallet")}
          </button>
          {feedback && <p className="form-error" role="alert">{feedback}</p>}
        </section>
      ) : (
        <>
          <div className="admin-ledger">
            <span className={`eligibility-pill ${data.paused ? "" : "eligible"}`}><span aria-hidden="true" />{data.paused ? "Paused" : "Policy enabled"}</span>
            <a className="transaction-link" href={`${explorer.replace(/\/$/, "")}/address/${data.sponsor}`} target="_blank" rel="noreferrer">Sponsor <code>{shortAddress(data.sponsor)}</code><ArrowUpRight size={14} aria-hidden="true" /></a>
          </div>
          <dl className="admin-metrics sponsor-overview">
            <div><dt>Locked vault balance</dt><dd>{phrs(data.lockedWei)} <span>PHRS</span></dd></div>
            <div><dt>Finalized block</dt><dd>{data.finalizedBlock}</dd></div>
            <div><dt>Indexed through</dt><dd>{data.indexedBlock ?? "Awaiting sync"}</dd></div>
          </dl>
          <PolicyControls data={data} busy={!!busy || !!pendingWrite} onChange={(change, onConfirmed) => setReview({ change, onConfirmed })} onboardingAddress={config?.onboarding} />
          <Analytics data={data} explorer={explorer} onInspect={setReceiptHash} />
          {(busy || write || feedback) && <div className="admin-feedback" aria-live="polite">
            {busy && <p><RefreshCw className="spinner" size={15} aria-hidden="true" /> {busy}</p>}
            {write && <p>Policy transaction {write.state} <TransactionLink hash={write.hash} explorer={explorer} /></p>}
            {feedback && <p className="form-error">{feedback}</p>}
            {pendingWrite && !busy && <button className="button button-secondary button-small" type="button" onClick={checkPolicyStatus}>Check transaction status</button>}
          </div>}
          {review && config && <PolicyReview change={review.change} data={data} rpcUrl={config.rpcUrl} onClose={() => setReview(undefined)} onConfirm={confirmReview} />}
          {receipt && <ReceiptDrawer key={receipt.hash} record={receipt} explorer={explorer} onClose={() => setReceiptHash(undefined)} />}
        </>
      )}
    </div>
  );
}
