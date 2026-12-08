"use client";

import {
  ArrowDown, ArrowRight, ArrowUpRight, BadgeCheck, Check, CircleAlert, CircleHelp, Copy,
  Fingerprint, Globe2, KeyRound, LogOut, RefreshCw, ShieldCheck, WalletCards, Waves,
} from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import type { ActivationState, WalletStatus } from "../lib/model";
import { ATLANTIC_EXPLORER } from "../lib/network";
import { actionLabel, ActivityTable, TransactionLink } from "./activity";
import { useOnboarding } from "./use-onboarding";
import { phrs, shortAddress, useWallet } from "./wallet-provider";
import { WalletDialog } from "./wallet-dialog";

const eligibilityLabels: Record<WalletStatus["eligibility"], string> = {
  setup: "Setup required",
  "activation-required": "Activation required",
  "invite-required": "Invite required",
  eligible: "Eligible",
  exhausted: "Allowance used",
  unavailable: "Sponsorship unavailable",
};

const activationLabels: Record<ActivationState["phase"], string> = {
  funding: "Waiting for Atlantic to confirm funding.",
  sweep: "Approve the return of unused activation funds.",
  confirming: "Waiting for the activation transfer to confirm.",
  enrolling: "Waiting for your sponsorship allowance to confirm.",
  complete: "Your account is activated.",
  failed: "Activation needs attention.",
};

function Balance({ value }: { value: string | null }) {
  return <span className="balance-value">{phrs(value)} <span>PHRS</span></span>;
}

function WalletPanel({ check, connect }: { check: ReturnType<typeof useOnboarding>; connect(): void }) {
  const { wallet, disconnect, switchBrowserNetwork } = useWallet();
  const [feedback, setFeedback] = useState("");
  const { status, wrongNetwork } = check;

  async function copyAddress() {
    if (!wallet) return;
    try {
      await navigator.clipboard.writeText(wallet.address);
      setFeedback("Wallet address copied.");
    } catch { setFeedback("Select your full wallet address in its explorer page."); }
  }

  async function switchNetwork() {
    try { await switchBrowserNetwork(); setFeedback(""); }
    catch { setFeedback("Switch to Pharos Atlantic Testnet in your wallet, then try again."); }
  }

  return (
    <section className="panel wallet-panel" aria-labelledby="wallet-title">
      <div className="panel-head">
        <span className="action-icon"><WalletCards size={19} aria-hidden="true" /></span>
        <h2 id="wallet-title">Your wallet</h2>
      </div>
      {wallet ? (
        <>
          <div className="wallet-address-row">
            <code title={wallet.address}>{shortAddress(wallet.address)}</code>
            <button className="icon-button copy-button" type="button" onClick={copyAddress} aria-label="Copy wallet address"><Copy size={15} aria-hidden="true" /></button>
          </div>
          {feedback && <p className="inline-feedback" role="status">{feedback}</p>}
        </>
      ) : <p className="muted wallet-disconnected">Connect to check your PHRS balance and eligibility.</p>}
      <dl className="wallet-metrics">
        <div>
          <dt>Native balance</dt>
          <dd><Balance value={status?.balanceWei ?? null} /></dd>
        </div>
        <div>
          <dt>Network</dt>
          <dd><span className={wrongNetwork ? "tone-warning" : ""}>{wrongNetwork ? "Wrong network" : "Atlantic testnet"}</span></dd>
        </div>
        <div>
          <dt>Allowance remaining</dt>
          <dd>
            {status
              ? <span className="quota-number">{status.remaining} <span>of {status.limit} actions</span></span>
              : <span className="muted">—</span>}
          </dd>
        </div>
      </dl>
      {status && status.limit > 0 && (
        <progress className="quota-progress" aria-label="Sponsored actions remaining" max={status.limit} value={status.remaining} />
      )}
      {wallet ? (
        <div className="wallet-footer">
          {wrongNetwork && <button type="button" className="button button-primary button-small" onClick={switchNetwork}>Switch to Atlantic</button>}
          <button type="button" className="text-button" onClick={() => { disconnect(); setFeedback(""); }}><LogOut size={15} aria-hidden="true" /> Disconnect</button>
        </div>
      ) : <button type="button" className="button button-secondary button-small wallet-connect" onClick={connect}>Connect wallet</button>}
    </section>
  );
}

function ActivationPanel({ state, explorer, busy, onSweep }: { state: ActivationState; explorer: string; busy?: string; onSweep(): void }) {
  return (
    <div className="context-block">
      <div className="context-heading"><KeyRound size={18} aria-hidden="true" /><strong>One-time activation</strong></div>
      <p>{state.message ?? activationLabels[state.phase]}</p>
      {state.sweep && state.phase === "sweep" && (
        <p>Return <strong>{phrs(state.sweep.valueWei)} PHRS</strong> to the funding wallet. The rest of the grant covers the transfer fee.</p>
      )}
      {(state.fundingHash || state.sweepHash || state.enrollmentHash) && (
        <div className="activation-links">
          {state.fundingHash && <TransactionLink hash={state.fundingHash} explorer={explorer}>Funding</TransactionLink>}
          {state.sweepHash && <TransactionLink hash={state.sweepHash} explorer={explorer}>Return transfer</TransactionLink>}
          {state.enrollmentHash && <TransactionLink hash={state.enrollmentHash} explorer={explorer}>Allowance grant</TransactionLink>}
        </div>
      )}
      {state.phase === "sweep" && <button type="button" className="button button-primary button-small" disabled={!!busy} onClick={onSweep}>Sign activation transfer <ArrowRight size={15} aria-hidden="true" /></button>}
    </div>
  );
}

function ActionPanel({ check, connect, explorer }: { check: ReturnType<typeof useOnboarding>; connect(): void; explorer: string }) {
  const { wallet, config, configError } = useWallet();
  const { status, history, busy, error, wrongNetwork } = check;
  const [invite, setInvite] = useState("");
  const [copied, setCopied] = useState<string>();
  const confirmed = history.find((item) => item.status === "confirmed" && item.payer === "sponsor"
    && ((item.action === "register" && status?.registered) || (item.action === "claimBadge" && status?.hasBadge)));
  const awaitingInvite = !status?.activation || status.activation.phase === "failed" || status.activation.phase === "complete";
  const needsInvite = status?.eligibility === "invite-required" || status?.eligibility === "activation-required";
  const enabled = config?.configured && wallet?.kind === "local" && !wrongNetwork;
  const eligibility = !config?.configured
    ? config ? eligibilityLabels.setup : configError ? "Service unavailable" : "Checking service"
    : status ? eligibilityLabels[status.eligibility] : wallet ? "Checking eligibility" : "Connect to check";
  const canUseActions = enabled && !check.inFlight && !busy && status?.activation?.phase !== "sweep";

  function continueWithInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void check.enroll(invite.trim());
  }

  return (
    <section className="panel actions-panel" aria-labelledby="actions-title">
      <div className="actions-head">
        <div>
          <h2 id="actions-title">Welcome actions</h2>
          <p>Complete your first actions with fees covered by the sponsor.</p>
        </div>
        <span className={`eligibility-pill ${status?.eligibility === "eligible" && enabled ? "eligible" : ""}`}><span aria-hidden="true" />{eligibility}</span>
      </div>

      {config && !config.configured && <div className="notice" role="status"><CircleAlert size={17} aria-hidden="true" /> Sponsor setup incomplete. A funded Atlantic deployment is required to submit actions.</div>}
      {configError && <div className="notice" role="status"><CircleAlert size={17} aria-hidden="true" /> {configError}</div>}
      {wrongNetwork && <div className="notice" role="status"><Globe2 size={17} aria-hidden="true" /> Switch your wallet to Pharos Atlantic Testnet to check your account.</div>}
      {wallet?.kind === "browser" && !wrongNetwork && (
        <div className="notice">
          <CircleHelp size={17} aria-hidden="true" />
          <span>Browser wallet connected for viewing. <button type="button" className="inline-button" onClick={connect}>Connect a testnet keyfile</button> to sign sponsored actions.</span>
        </div>
      )}
      {status?.eligibility === "exhausted" && <div className="notice" role="status"><CircleAlert size={17} aria-hidden="true" /> You’ve used this wallet’s sponsored allowance. You can still view confirmed activity.</div>}
      {status?.eligibility === "unavailable" && <div className="notice" role="status"><CircleAlert size={17} aria-hidden="true" /> The sponsor is unavailable. Refresh your wallet status before trying again.</div>}

      {enabled && awaitingInvite && needsInvite && (
        <form className="context-block invite-form" onSubmit={continueWithInvite}>
          <div className="context-heading"><KeyRound size={18} aria-hidden="true" /><strong>{status?.active ? "Request sponsored actions" : "Activate your wallet"}</strong></div>
          <p>{status?.active ? "Enter your invite to enable an allowance for this wallet." : "Use your invite to request a one-time PHRS grant. You don’t need to buy gas."}</p>
          <label htmlFor="invite">Invite code</label>
          <div className="field-row">
            <input id="invite" maxLength={160} autoComplete="off" value={invite} onChange={(event) => setInvite(event.target.value)} required />
            <button type="submit" className="button button-primary button-small" disabled={!!busy || !invite.trim()}>{status?.active ? "Use invite" : "Request activation"}</button>
          </div>
        </form>
      )}
      {enabled && status?.activation && status.activation.phase !== "complete" && (
        <ActivationPanel state={status.activation} explorer={explorer} busy={busy} onSweep={() => void check.sweep()} />
      )}

      <div className="action-list">
        {(["register", "claimBadge"] as const).map((action, index) => {
          const state = status?.actions.find((entry) => entry.id === action);
          const complete = action === "register" ? status?.registered : status?.hasBadge;
          const valid = canUseActions && state?.eligible && !complete;
          const Icon = action === "register" ? Fingerprint : BadgeCheck;
          return (
            <div className="action-row" key={action}>
              <span className="action-icon"><Icon size={22} aria-hidden="true" /></span>
              <div className="action-row-copy">
                <h3>{actionLabel(action)}</h3>
                <p>{action === "register" ? "Record your wallet on Atlantic." : "Claim your badge after registration."}</p>
                {state?.reason && enabled && !state.eligible && !complete && <small>{state.reason}</small>}
              </div>
              {complete ? <span className="done-label"><Check size={15} aria-hidden="true" /> Complete</span> : (
                <button type="button" className={`button button-small ${valid ? "button-primary" : "button-secondary"}`}
                  disabled={!valid} aria-label={action === "register" ? "Sign and register" : "Sign and claim badge"}
                  onClick={() => void check.sponsor(action)}>
                  {index === 0 ? "Register" : "Claim badge"} <ArrowRight size={15} aria-hidden="true" />
                </button>
              )}
            </div>
          );
        })}
      </div>

      {busy && <p className="notice inline-feedback" role="status"><RefreshCw className="spinner" size={15} aria-hidden="true" /> {busy}</p>}
      {error && <div className="notice notice-error" role="alert"><CircleAlert size={17} aria-hidden="true" /> {error}</div>}
      {confirmed && (
        <div className="confirmation" role="status">
          <BadgeCheck size={22} aria-hidden="true" />
          <div>
            <strong>Sponsored transaction confirmed</strong>
            <p>{actionLabel(confirmed.action === "claimBadge" ? "claimBadge" : "register")} · {status?.remaining} sponsored actions remaining</p>
            <div className="activation-links">
              <TransactionLink hash={confirmed.hash} explorer={explorer}>Verify transaction</TransactionLink>
              <button type="button" className="inline-button" onClick={async () => {
                try { await navigator.clipboard.writeText(confirmed.hash); setCopied(confirmed.hash); }
                catch { setCopied(undefined); }
              }}><Copy size={13} aria-hidden="true" /> {copied === confirmed.hash ? "Hash copied" : "Copy hash"}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

const demoSteps = [
  ["Connect a wallet", "Create a testnet wallet or open an encrypted Atlantic keyfile."],
  ["Inspect your balance", "Check the wallet’s native PHRS balance before the sponsored action."],
  ["Check eligibility", "Activate a fresh wallet with your invite or use an existing activated wallet."],
  ["Choose an action", "Register your wallet, or claim the badge if you’ve registered."],
  ["Sign the action", "Sign the sponsored Atlantic transaction from your testnet wallet."],
  ["Verify the result", "Open the confirmed transaction in Atlantic Explorer."],
  ["Check your allowance", "Review the remaining on-chain allowance for this wallet."],
];

function DemoWalkthrough({ check }: { check: ReturnType<typeof useOnboarding> }) {
  const { wallet } = useWallet();
  const { status, history } = check;
  const hasConfirmed = history.some((item) => item.status === "confirmed");
  const hasSubmitted = history.length > 0;
  const current = !wallet ? 0 : status?.balanceWei == null ? 1
    : !status.active || status.eligibility === "invite-required" || status.eligibility === "activation-required" ? 2
      : check.busy ? 4 : !hasSubmitted ? 3 : !hasConfirmed ? 5 : 6;
  return (
    <section className="panel walkthrough" aria-labelledby="walkthrough-title">
      <h2 id="walkthrough-title">Your walkthrough</h2>
      <ol>
        {demoSteps.map(([label, description], index) => (
          <li key={label} aria-current={index === current ? "step" : undefined}>
            <span className="step-marker" aria-hidden="true">{index < current ? <Check size={15} /> : index + 1}</span>
            <span><strong>{label}</strong><span>{description}</span></span>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function OnboardingExperience({ demo = false }: { demo?: boolean }) {
  const { wallet, config } = useWallet();
  const [connectOpen, setConnectOpen] = useState(false);
  const check = useOnboarding();
  const explorer = config?.explorerUrl ?? ATLANTIC_EXPLORER;
  const connect = () => setConnectOpen(true);
  return (
    <>
      {demo ? (
        <section className="demo-intro">
          <p className="network-label"><Waves size={16} aria-hidden="true" /> Atlantic Testnet</p>
          <h1>Run the live onboarding demo</h1>
          <p>Try a sponsored action, then verify the transaction and fee payer.</p>
          {wallet
            ? <a className="button button-secondary" href="#onboarding">Continue to actions <ArrowDown size={17} aria-hidden="true" /></a>
            : <button className="button button-primary" type="button" onClick={connect}>Connect wallet <ArrowRight size={17} aria-hidden="true" /></button>}
        </section>
      ) : (
        <section className="hero">
          <div className="hero-copy">
            <p className="network-label"><Waves size={16} aria-hidden="true" /> Atlantic Testnet</p>
            <h1>Get started on Pharos without needing gas tokens.</h1>
            <p>Register your test wallet and claim a welcome badge. Pharos Welcome covers the network fees for eligible actions.</p>
            <div className="hero-actions">
              {wallet
                ? <a className="button button-primary" href="#onboarding">View my wallet <ArrowDown size={17} aria-hidden="true" /></a>
                : <button className="button button-primary" type="button" onClick={connect}>Connect wallet <ArrowRight size={17} aria-hidden="true" /></button>}
              <Link className="text-button hero-demo-link" href="/demo">View judge demo <ArrowUpRight size={16} aria-hidden="true" /></Link>
            </div>
          </div>
          <div className="hero-visual" aria-hidden="true">
            <div className="visual-caption">
              <span className="visual-icon"><ShieldCheck size={24} strokeWidth={1.75} /></span>
              <div><strong>Native sponsorship</strong><span>The sponsor pays eligible fees</span></div>
            </div>
          </div>
        </section>
      )}
      <div className={`onboarding-grid ${demo ? "demo-grid" : ""}`} id="onboarding">
        <div className="wallet-column">
          <WalletPanel check={check} connect={connect} />
          {demo && <DemoWalkthrough check={check} />}
        </div>
        <div className="activity-column">
          <ActionPanel check={check} connect={connect} explorer={explorer} />
          <section className="panel history-panel" aria-labelledby="history-title">
            <div className="history-head">
              <div>
                <h2 id="history-title">Transaction history</h2>
                <p>Check the status, fee payer and explorer record.</p>
              </div>
              {wallet && !check.wrongNetwork && <button type="button" className="icon-button" aria-label="Refresh transactions" onClick={() => void check.refresh()}><RefreshCw size={16} aria-hidden="true" /></button>}
            </div>
            <ActivityTable history={check.history} explorer={explorer} />
          </section>
        </div>
      </div>
      <WalletDialog open={connectOpen} onClose={() => setConnectOpen(false)} />
    </>
  );
}
