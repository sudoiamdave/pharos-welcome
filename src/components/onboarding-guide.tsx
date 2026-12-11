"use client";

import { ArrowRight, BadgeCheck, Check, CircleAlert, Clock3, RefreshCw } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import type { ActivationState, TransactionRecord, WalletStatus } from "../lib/model";
import { actionLabel, ActivityTable, TransactionLink, TransactionStatus } from "./activity";
import { ReceiptDrawer } from "./receipt-drawer";
import type { useOnboarding } from "./use-onboarding";
import { phrs, useWallet } from "./wallet-provider";
import { WalletSummary } from "./wallet-summary";

type OnboardingCheck = ReturnType<typeof useOnboarding>;

const steps = [
  { id: "connect", label: "Connect" },
  { id: "prepare", label: "Prepare" },
  { id: "register", label: "Register" },
  { id: "test", label: "Test" },
  { id: "verify", label: "Verify" },
] as const;
export type OnboardingStep = (typeof steps)[number]["id"];

const receiptLabels: Record<TransactionRecord["action"], string> = {
  register: "View registration receipt",
  claimBadge: "View badge receipt",
  runTest: "View test receipt",
  other: "View transaction receipt",
};

const activationLabels: Record<ActivationState["phase"], string> = {
  funding: "Waiting for Atlantic to confirm your activation grant.",
  sweep: "Sign the return transfer to finish activating your wallet.",
  confirming: "Waiting for Atlantic to confirm the return transfer.",
  enrolling: "Waiting for Atlantic to confirm your sponsorship allowance.",
  complete: "Your wallet is activated.",
  failed: "Activation needs attention. Contact the demo operator.",
};

function GuideStep({ id, title, current, children }: {
  id: OnboardingStep;
  title: string;
  current: boolean;
  children: ReactNode;
}) {
  return (
    <section className="guide-step" data-active={current} aria-labelledby={`guide-${id}`}>
      <h2 id={`guide-${id}`} tabIndex={-1}>{title}</h2>
      {children}
    </section>
  );
}

function ActivationPanel({ state, explorer, disabled, onSweep }: {
  state: ActivationState;
  explorer: string;
  disabled: boolean;
  onSweep(): void;
}) {
  const failed = state.phase === "failed";
  return (
    <div className={`context-block ${failed ? "context-error" : ""}`}>
      <p role={failed ? "alert" : "status"}>{state.message ?? activationLabels[state.phase]}</p>
      {state.sweep && state.phase === "sweep" && (
        <>
          <p>Return <strong>{phrs(state.sweep.valueWei, 18)} PHRS</strong> to the funding wallet at <code>{state.sweep.to}</code>. The rest of the grant covers the transfer fee.</p>
          <button type="button" className="button button-primary" disabled={disabled} onClick={onSweep}>Sign activation transfer <ArrowRight size={16} aria-hidden="true" /></button>
        </>
      )}
      {(state.fundingHash || state.sweepHash || state.enrollmentHash) && (
        <div className="activation-links">
          {state.fundingHash && <TransactionLink hash={state.fundingHash} explorer={explorer}>Funding</TransactionLink>}
          {state.sweepHash && <TransactionLink hash={state.sweepHash} explorer={explorer}>Return transfer</TransactionLink>}
          {state.enrollmentHash && <TransactionLink hash={state.enrollmentHash} explorer={explorer}>Allowance grant</TransactionLink>}
        </div>
      )}
    </div>
  );
}

function PrepareStep({ check, explorer, canSign, prepared, warmup, showPlayground }: {
  check: OnboardingCheck;
  explorer: string;
  canSign: boolean;
  prepared: boolean;
  warmup: boolean;
  showPlayground: boolean;
}) {
  const [invite, setInvite] = useState("");
  const { status, busy, readError } = check;
  const activation = status?.activation;
  const canPrepare = canSign && !activation;
  const needsPublicActivation = warmup && canPrepare && status?.eligibility === "activation-required";
  const needsInvite = !warmup && canPrepare
    && (status?.eligibility === "invite-required" || status?.eligibility === "activation-required");
  const hasRegisteredForTest = showPlayground && status?.registered;
  const unavailableReason = warmup ? status?.actions.find((action) => action.id === "register")?.reason : undefined;

  function submitInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void check.enroll(invite.trim());
  }

  return (
    <>
      <p>Check your PHRS balance and sponsorship allowance.</p>
      {needsPublicActivation && (
        <div className="context-block">
          <p>Request a one-time PHRS grant to activate your wallet. Then sign a transfer to return any unused PHRS.</p>
          <button type="button" className="button button-primary" disabled={!!busy} onClick={() => void check.enroll()}>
            Request activation <ArrowRight size={16} aria-hidden="true" />
          </button>
        </div>
      )}
      {needsInvite && (
        <form className="context-block invite-form" onSubmit={submitInvite}>
          <p>{status?.active
            ? "Use your demo invite to request a sponsored allowance for this wallet."
            : "Use your demo invite to request a one-time PHRS grant and activate your wallet."}</p>
          <label htmlFor="invite">Invite code</label>
          <div className="field-row">
            <input id="invite" maxLength={128} autoComplete="off" value={invite} onChange={(event) => setInvite(event.target.value)} required />
            <button type="submit" className="button button-primary" disabled={!!busy || !invite.trim()}>{status?.active ? "Use invite" : "Request activation"}</button>
          </div>
        </form>
      )}
      {activation && <ActivationPanel state={activation} explorer={explorer} disabled={!canSign || !!busy} onSweep={() => void check.sweep()} />}
      {prepared && !activation && <p className="step-completion"><Check size={17} aria-hidden="true" /> Wallet prepared</p>}
      {!status && canSign && !readError && <p role="status">Checking your Atlantic wallet…</p>}
      {!hasRegisteredForTest && status?.eligibility === "exhausted" && <p className="notice">{warmup ? "This wallet is already registered." : "This wallet has used its sponsored allowance."}</p>}
      {!hasRegisteredForTest && status?.eligibility === "unavailable" && activation?.phase !== "failed" && (
        <p className="notice">{unavailableReason ?? "Sponsorship is unavailable for this wallet. Refresh its status before trying again."}</p>
      )}
    </>
  );
}

function TestContract({ check, canUseActions }: { check: OnboardingCheck; canUseActions: boolean }) {
  const { status, readError } = check;
  const playground = readError ? undefined : status?.playground;
  const action = status?.actions.find((entry) => entry.id === "runTest");
  const canRun = canUseActions && status?.registered && !!playground?.remaining && action?.eligible;
  const allowanceFeedback = playground?.remaining === 0 ? "This wallet has used all its sponsored test runs." : undefined;
  const feedback = status?.registered
    ? action?.reason ?? allowanceFeedback
    : "Register your wallet to unlock this test.";

  return (
    <>
      <p>FaucetSponsor covers eligible runs. Each successful run updates this wallet’s on-chain counter.</p>
      {playground && <p role="status"><strong>{playground.used} of {playground.limit} successful tests</strong> · {playground.remaining} remaining</p>}
      {feedback && <p className="inline-feedback">{feedback}</p>}
      {canRun && status.balanceWei && status.balanceWei !== "0" && (
        <p>If Atlantic includes a transaction after sponsorship is declined, your wallet may pay the fee.</p>
      )}
      <button type="button" className="button button-primary" disabled={!canRun} onClick={() => void check.sponsor("runTest")}>
        Sign and run test <ArrowRight size={16} aria-hidden="true" />
      </button>
    </>
  );
}

function paidBySponsor(record: TransactionRecord | undefined, status: WalletStatus | undefined) {
  if (record?.status !== "confirmed" || record.payer !== "sponsor" || record.blockNumber === null || record.feeWei === null) return false;
  switch (record.action) {
    case "register": return !!status?.registered;
    case "claimBadge": return !!status?.hasBadge;
    case "runTest": return !!status?.registered && !!status.playground?.used;
    case "other": return false;
  }
}

export function focusGuideStep(step: OnboardingStep) {
  const heading = document.getElementById(`guide-${step}`);
  heading?.focus({ preventScroll: true });
  heading?.scrollIntoView({ block: "start" });
}

export function OnboardingGuide({ check, connect, explorer }: {
  check: OnboardingCheck;
  connect(): void;
  explorer: string;
}) {
  const { wallet, config, configError } = useWallet();
  const { status, history, wrongNetwork, busy, error, readError, inFlight, submitted } = check;
  const warmup = config?.sponsorshipMode === "faucet-warmup";
  const showPlayground = warmup && !!config.playground;
  const [receiptSelection, setReceiptSelection] = useState<{ hash: TransactionRecord["hash"]; wallet: typeof wallet }>();
  const connected = !!wallet;
  const signingWallet = wallet?.kind === "local";
  const canSign = signingWallet && !!config?.configured && !readError;
  const prepared = !!status?.active && status.limit > 0 && (!status.activation || status.activation.phase === "complete");
  const canUseActions = canSign && !!status?.configured && prepared && status.eligibility === "eligible" && !busy && !inFlight;
  const registrationNeedsActivation = warmup && canSign && status?.eligibility === "activation-required";
  const registerAction = status?.actions.find((entry) => entry.id === "register");
  const claimAction = status?.actions.find((entry) => entry.id === "claimBadge");
  const registration = history.find((record) => record.action === "register");
  const badge = history.find((record) => record.action === "claimBadge");
  const testRun = history.find((record) => record.action === "runTest");
  const followUpReceipt = showPlayground ? testRun : badge;
  const activeReceipt = submitted ?? history.find((record) => record.status === "pending" && record.action !== "other")
    ?? (status?.registered ? followUpReceipt ?? registration : registration);
  const verified = paidBySponsor(activeReceipt, status);
  const registrationPending = activeReceipt?.action === "register" && activeReceipt.status === "pending";
  const testNext = showPlayground && status?.registered && !!status.playground?.remaining && !inFlight && testRun?.status !== "confirmed";
  const current: OnboardingStep = !connected ? "connect" : !signingWallet ? "register" : !prepared ? "prepare"
    : testNext ? "test" : status.registered || registrationPending ? "verify" : "register";
  const completed: Record<OnboardingStep, boolean> = {
    connect: connected,
    prepare: prepared,
    register: !!status?.registered,
    test: !!status?.playground?.used,
    verify: verified,
  };
  const receipt = receiptSelection?.wallet === wallet
    ? history.find((record) => record.hash === receiptSelection.hash)
    : undefined;

  function inspect(hash: TransactionRecord["hash"]) {
    setReceiptSelection({ hash, wallet });
  }

  return (
    <>
      <nav className="step-nav" aria-label="Onboarding steps">
        <ol style={showPlayground ? { gridTemplateColumns: "repeat(auto-fit, minmax(5rem, 1fr))" } : undefined}>
          {steps.filter(({ id }) => id !== "test" || showPlayground).map(({ id, label }, index) => (
            <li key={id}>
              <button type="button" aria-current={id === current ? "step" : undefined} data-complete={completed[id]} onClick={() => focusGuideStep(id)}>
                <span className="step-marker" aria-hidden="true">{completed[id] ? <Check size={15} /> : index + 1}</span>
                <span>{id === "connect" && connected ? "Connected" : label}</span>
                {completed[id] && <span className="visually-hidden">, complete</span>}
              </button>
            </li>
          ))}
        </ol>
      </nav>
      {(configError || (config && !config.configured)) && (
        <p className="notice guide-notice" role="status"><CircleAlert size={17} aria-hidden="true" /> {configError ?? "Sponsor setup is incomplete. A funded Atlantic deployment is required to submit actions."}</p>
      )}
      {warmup && <p className="notice guide-notice"><strong>Campaign warmup</strong> {showPlayground
        ? "FaucetSponsor covers registration and eligible test runs." : "FaucetSponsor covers one registration per eligible wallet."}</p>}
      {busy && <p className="notice guide-notice" role="status"><RefreshCw className="spinner" size={17} aria-hidden="true" /> {busy}</p>}
      {error && <p className="notice notice-error guide-notice" role="alert"><CircleAlert size={17} aria-hidden="true" /> {error}</p>}
      <div className="guide-layout">
        <div className="panel guide-steps">
          <GuideStep id="connect" title={connected ? "Connected" : "Connect"} current={current === "connect"}>
            {connected ? (
              <>
                <p className="step-completion" role="status"><Check size={17} aria-hidden="true" /> {signingWallet ? "Atlantic signing wallet" : "Wallet extension · View only"}</p>
                {wrongNetwork && <p>Switch your extension to Atlantic Testnet to view its balance and activity.</p>}
              </>
            ) : (
              <>
                <p>Create a test wallet or open a saved encrypted backup.</p>
                <button className="button button-primary" type="button" onClick={connect}>Connect wallet <ArrowRight size={17} aria-hidden="true" /></button>
              </>
            )}
          </GuideStep>
          <GuideStep id="prepare" title="Prepare" current={current === "prepare"}>
            <PrepareStep key={wallet?.address} check={check} explorer={explorer} canSign={canSign} prepared={prepared} warmup={warmup} showPlayground={showPlayground} />
          </GuideStep>
          <GuideStep id="register" title="Register" current={current === "register"}>
            <p>Sign a transaction to register your wallet on Atlantic. The sponsor pays the fee for eligible actions.</p>
            {warmup && canUseActions && !status?.registered && registerAction?.eligible && status?.balanceWei && status.balanceWei !== "0" && (
              <p>If Atlantic includes a transaction after sponsorship is declined, your wallet may pay the fee.</p>
            )}
            {status?.registered && <p className="step-completion"><Check size={17} aria-hidden="true" /> Wallet registered</p>}
            {connected && !signingWallet && (
              <div className="context-block">
                <p>Create or unlock an Atlantic test wallet to sign sponsored transactions.</p>
                <button type="button" className="button button-primary" onClick={connect}>
                  Use a signing wallet <ArrowRight size={16} aria-hidden="true" />
                </button>
              </div>
            )}
            {(!connected || signingWallet) && !status?.registered && (
              registrationNeedsActivation ? (
                <button type="button" className="button button-primary" onClick={() => focusGuideStep("prepare")}>
                  Continue to activation <ArrowRight size={16} aria-hidden="true" />
                </button>
              ) : (
                <button type="button" className="button button-primary" disabled={!canUseActions || !registerAction?.eligible} onClick={() => void check.sponsor("register")}>
                  Sign and register <ArrowRight size={16} aria-hidden="true" />
                </button>
              )
            )}
            {status?.eligibility === "eligible" && !status.registered && registerAction?.reason && (
              <p className="inline-feedback">{registerAction.reason}</p>
            )}
            {status?.registered && !showPlayground && (
              <div className="badge-action">
                <div><h3>Claim welcome badge</h3><p>{status.hasBadge ? "Welcome badge claimed." : warmup ? "Badge claims require WelcomeSponsor." : "Add the welcome badge to this test wallet."}</p></div>
                {!status.hasBadge && <button type="button" className="button button-secondary" disabled={!canUseActions || !claimAction?.eligible} onClick={() => void check.sponsor("claimBadge")}>Sign and claim badge</button>}
              </div>
            )}
          </GuideStep>
          {showPlayground && <GuideStep id="test" title="Test contract" current={current === "test"}>
            <TestContract check={check} canUseActions={canUseActions} />
          </GuideStep>}
          <GuideStep id="verify" title="Verify" current={current === "verify"}>
            <p>Open the receipt to check the result and who paid the fee.</p>
            {activeReceipt ? (
              <div className={`verify-summary ${verified ? "confirmation" : ""}`} role="status">
                {verified && <BadgeCheck size={21} aria-hidden="true" />}
                <div>
                  {verified && <strong>Sponsored transaction confirmed</strong>}
                  <div className="verify-result"><span>{actionLabel(activeReceipt.action)}</span><TransactionStatus status={activeReceipt.status} /></div>
                  {activeReceipt.status === "pending" && <p><Clock3 size={15} aria-hidden="true" /> Waiting for an Atlantic receipt.</p>}
                </div>
              </div>
            ) : (
              <p className="inline-feedback">{status?.registered ? "No indexed onboarding receipt for this wallet." : "A receipt will appear after you submit a transaction."}</p>
            )}
            {activeReceipt && <button type="button" className="button button-secondary" onClick={() => inspect(activeReceipt.hash)}>
              {receiptLabels[activeReceipt.action]}
            </button>}
          </GuideStep>
        </div>
        <div className="guide-side">
          <WalletSummary check={check} />
          <section className="panel history-panel" aria-labelledby="history-title">
            <div className="history-head">
              <h2 id="history-title">Wallet activity</h2>
              {wallet && !wrongNetwork && <button type="button" className="icon-button" aria-label="Refresh transactions" onClick={() => void check.refresh()}><RefreshCw size={17} aria-hidden="true" /></button>}
            </div>
            <ActivityTable history={history} explorer={explorer} onInspect={inspect} />
          </section>
        </div>
      </div>
      {receipt && <ReceiptDrawer key={receipt.hash} record={receipt} explorer={explorer} onClose={() => setReceiptSelection(undefined)} />}
    </>
  );
}
