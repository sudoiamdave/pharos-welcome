"use client";

import { ArrowRight, BadgeCheck, Check, ChevronDown, CircleAlert, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ActivationState, TransactionRecord, WalletStatus } from "../lib/model";
import { ActivityTable, feePayerLabel, TransactionLink, TransactionStatus } from "./activity";
import { ReceiptDrawer } from "./receipt-drawer";
import type { useOnboarding } from "./use-onboarding";
import { phrs, shortAddress, useWallet } from "./wallet-provider";
import { WalletSummary } from "./wallet-summary";

type OnboardingCheck = ReturnType<typeof useOnboarding>;
type InspectReceipt = (record: TransactionRecord) => void;

const steps = [
  { id: "wallet", label: "Wallet" },
  { id: "join", label: "Join sponsorship" },
  { id: "test", label: "Run a test" },
  { id: "receipt", label: "Receipt" },
] as const;

const receiptLabels: Record<TransactionRecord["action"], string> = {
  register: "View registration receipt",
  claimBadge: "View badge receipt",
  runTest: "View test receipt",
  other: "View transaction receipt",
};

const activationLabels: Record<ActivationState["phase"], string> = {
  funding: "Waiting for Atlantic to confirm your activation grant.",
  sweep: "The grant has arrived. Return the unused PHRS to finish activation.",
  confirming: "Waiting for Atlantic to confirm the return transfer.",
  enrolling: "Waiting for Atlantic to confirm your sponsorship allowance.",
  complete: "Your wallet is activated.",
  failed: "Activation needs attention. Check your wallet status to see if it can continue.",
};

function GuidePanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="guide-step" aria-labelledby="guide-current">
      <h2 id="guide-current" tabIndex={-1}>{title}</h2>
      {children}
    </section>
  );
}

function ActivationStep({ state, check, disabled }: { state: ActivationState; check: OnboardingCheck; disabled: boolean }) {
  const sweep = state.phase === "sweep" ? state.sweep : undefined;
  const grant = sweep ? BigInt(sweep.valueWei) + BigInt(sweep.gas) * BigInt(sweep.priceWei) : undefined;
  const balance = check.status?.balanceWei ? BigInt(check.status.balanceWei) : undefined;
  const preserved = grant !== undefined && balance !== undefined && balance > grant ? balance - grant : undefined;
  return (
    <GuidePanel title={sweep ? "Finish activating your wallet" : "Wallet activation"}>
      <p role={state.phase === "failed" ? "alert" : "status"}>{state.message ?? activationLabels[state.phase]}</p>
      {sweep ? (
        <>
          <p>Return <strong>{phrs(sweep.valueWei, 18)} PHRS</strong> to <code>{sweep.to}</code>. The rest of the grant covers the transfer fee.</p>
          {preserved !== undefined && <p className="guide-note">The existing <strong>{phrs(String(preserved), 18)} PHRS</strong> in this wallet stays in your wallet.</p>}
          <button type="button" className="button button-primary" disabled={disabled} onClick={() => void check.sweep()}>
            Sign activation transfer <ArrowRight size={16} aria-hidden="true" />
          </button>
        </>
      ) : <button type="button" className="button button-secondary" onClick={() => void check.refresh()}>Check wallet status</button>}
    </GuidePanel>
  );
}

function InviteStep({ check, disabled }: { check: OnboardingCheck; disabled: boolean }) {
  const [invite, setInvite] = useState("");
  const active = check.status?.active;
  return (
    <GuidePanel title="Join the private demo">
      <p>{active ? "Enter your demo invite to add a sponsorship allowance to this wallet." : "Enter your demo invite to request the PHRS grant for one-time activation."}</p>
      <form className="invite-form" onSubmit={(event) => { event.preventDefault(); void check.enroll(invite.trim()); }}>
        <label htmlFor="invite">Invite code</label>
        <div className="field-row">
          <input id="invite" maxLength={128} autoComplete="off" value={invite} onChange={(event) => setInvite(event.target.value)} required />
          <button type="submit" className="button button-primary" disabled={disabled || !invite.trim()}>{active ? "Use invite" : "Request activation"}</button>
        </div>
      </form>
    </GuidePanel>
  );
}

function PayerNotice({ status }: { status: WalletStatus | undefined }) {
  return status?.balanceWei && status.balanceWei !== "0"
    ? <p className="guide-note">Your wallet may pay if Atlantic includes the transaction after sponsorship is declined.</p>
    : null;
}

function ReceiptResult({ record, status, check, inspect }: {
  record: TransactionRecord;
  status: WalletStatus | undefined;
  check: OnboardingCheck;
  inspect: InspectReceipt;
}) {
  const pending = record.status === "pending";
  const actionRecorded = record.action === "register" ? status?.registered
    : record.action === "runTest" ? status?.registered && status.playground?.used
    : record.action === "claimBadge" && status?.hasBadge;
  const sponsored = record.status === "confirmed" && record.payer === "sponsor"
    && record.blockNumber !== null && record.feeWei !== null && !!actionRecorded;

  return (
    <>
      <div className={`verify-summary${sponsored ? " confirmation" : ""}`} role="status">
        {sponsored && <BadgeCheck size={21} aria-hidden="true" />}
        <div>
          {sponsored && <strong>Sponsored transaction confirmed</strong>}
          <div className="verify-result">
            <TransactionStatus status={record.status} />
            {pending ? <span>Waiting for an Atlantic receipt.</span>
              : record.status === "rejected" ? <span>{record.note ?? "Atlantic declined the transaction."}</span>
              : <span>{feePayerLabel(record)}{record.feeWei !== null && record.payer !== "unresolved" ? ` · ${phrs(record.feeWei, 18)} PHRS` : ""}</span>}
          </div>
        </div>
      </div>
      <div className="guide-actions">
        {pending && <button type="button" className="button button-secondary" onClick={() => void check.refresh()}>Check transaction status</button>}
        <button type="button" className="text-button" onClick={() => inspect(record)}>{receiptLabels[record.action]}</button>
      </div>
    </>
  );
}

function JoinStep({ check, ready, warmup, showPlayground, registration, inspect, connect }: {
  check: OnboardingCheck;
  ready: boolean;
  warmup: boolean;
  showPlayground: boolean;
  registration?: TransactionRecord;
  inspect: InspectReceipt;
  connect(mode: "create" | "menu"): void;
}) {
  const { wallet, switchBrowserNetwork } = useWallet();
  const [networkFeedback, setNetworkFeedback] = useState("");
  const { status, busy, readError, inFlight } = check;
  const activation = status?.activation;
  const register = status?.actions.find((action) => action.id === "register");

  async function switchNetwork() {
    try {
      await switchBrowserNetwork();
      setNetworkFeedback("");
    } catch {
      setNetworkFeedback("Switch to Pharos Atlantic Testnet in your browser wallet, then try again.");
    }
  }

  if (check.wrongNetwork) {
    return (
      <GuidePanel title="Switch to Atlantic">
        <p>Your connected wallet is on another network. Switch it to Pharos Atlantic Testnet before joining sponsorship.</p>
        <div className="guide-actions">
          <button type="button" className="button button-primary" onClick={() => void switchNetwork()}>Switch network</button>
        </div>
        {networkFeedback && <p className="notice notice-error" role="alert">{networkFeedback}</p>}
      </GuidePanel>
    );
  }

  if (registration?.status === "pending") {
    return (
      <GuidePanel title="Confirming your registration">
        <p>Atlantic must confirm your registration before you can continue.</p>
        <ReceiptResult record={registration} status={status} check={check} inspect={inspect} />
      </GuidePanel>
    );
  }
  if (!status && !readError) {
    return <GuidePanel title="Checking your wallet"><p role="status">Reading your wallet status from Atlantic…</p></GuidePanel>;
  }
  if (ready && activation && activation.phase !== "complete") {
    return <ActivationStep state={activation} check={check} disabled={!!busy || inFlight} />;
  }
  if (ready && warmup && status?.eligibility === "activation-required") {
    return (
      <GuidePanel title="Activate your wallet">
        <p>Atlantic requires a one-time activation for new wallets. We’ll send a small PHRS grant. You’ll sign a transfer to return the unused PHRS.</p>
        <button type="button" className="button button-primary" disabled={!!busy || inFlight} onClick={() => void check.enroll()}>
          Request activation <ArrowRight size={16} aria-hidden="true" />
        </button>
      </GuidePanel>
    );
  }
  if (ready && !warmup && (status?.eligibility === "invite-required" || status?.eligibility === "activation-required")) {
    return <InviteStep check={check} disabled={!!busy || inFlight} />;
  }
  const eligible = ready && status?.active && status.eligibility === "eligible" && register?.eligible;
  return (
    <GuidePanel title="Register your wallet">
      {eligible ? (
        <>
          <p>Sign once to add this address to the app’s registry on Atlantic. {warmup ? "FaucetSponsor" : "The sponsor"} can cover the fee{showPlayground ? ", and registration unlocks sponsored contract tests." : "."}</p>
          {wallet?.kind === "browser" && <p className="guide-note">Your extension will ask you to sign the Pharos registration digest. This is the native 0x53 sender signature, not a standard transfer.</p>}
          <PayerNotice status={warmup ? status : undefined} />
          <button type="button" className="button button-primary" disabled={!!busy || inFlight} onClick={() => void check.sponsor("register")}>
            Sign and register <ArrowRight size={16} aria-hidden="true" />
          </button>
          {wallet?.kind === "browser" && <button type="button" className="text-button" onClick={() => connect("menu")}>Use a different signing wallet</button>}
          {inFlight && <p role="status">Waiting for your earlier transaction to settle.</p>}
        </>
      ) : (
        <>
          {!readError && <p>{register?.reason ?? "Registration is temporarily unavailable."}</p>}
          <button type="button" className="button button-secondary" onClick={() => void check.refresh()}>Check wallet status</button>
        </>
      )}
      {registration && <ReceiptResult record={registration} status={status} check={check} inspect={inspect} />}
    </GuidePanel>
  );
}

function TestAllowance({ status }: { status: WalletStatus | undefined }) {
  const allowance = status?.playground;
  if (!allowance) return null;
  const { limit, remaining } = allowance;
  return (
    <p className="guide-allowance" role="status">
      <strong>{remaining === 0 ? `All ${limit} sponsored tests used`
        : `${remaining} sponsored ${remaining === 1 ? "test" : "tests"} remaining`}</strong>
    </p>
  );
}

function TestStep({ check, canRun }: { check: OnboardingCheck; canRun: boolean }) {
  const { status, readError, busy, inFlight } = check;
  const action = status?.actions.find((entry) => entry.id === "runTest");
  return (
    <GuidePanel title="Run a sponsored test">
      <p>Your wallet is registered. Sign a test transaction to update your on-chain counter. FaucetSponsor covers eligible runs.</p>
      <TestAllowance status={status} />
      {canRun ? (
        <>
          <PayerNotice status={status} />
          <button type="button" className="button button-primary" disabled={!!busy || inFlight} onClick={() => void check.sponsor("runTest")}>
            Sign and run test <ArrowRight size={16} aria-hidden="true" />
          </button>
          {inFlight && <p role="status">Waiting for your earlier transaction to settle.</p>}
        </>
      ) : status?.playground?.remaining !== 0 && (
        <>
          {!readError && <p>{action?.reason ?? "Sponsorship is temporarily unavailable."}</p>}
          <button type="button" className="button button-secondary" onClick={() => void check.refresh()}>Check wallet status</button>
        </>
      )}
    </GuidePanel>
  );
}

function ReceiptStep({ status, record, check, inspect, showPlayground, canRun, canClaim }: {
  status: WalletStatus | undefined;
  record?: TransactionRecord;
  check: OnboardingCheck;
  inspect: InspectReceipt;
  showPlayground: boolean;
  canRun: boolean;
  canClaim: boolean;
}) {
  const canRepeat = showPlayground && canRun && record?.status !== "pending";
  const testUnavailable = showPlayground && !canRun && record?.status !== "pending" && status?.playground?.remaining !== 0;
  const runLabel = record?.status === "confirmed" ? "Sign and run another test" : "Retry sponsored test";
  const disabled = !!check.busy || check.inFlight;
  return (
    <GuidePanel title={showPlayground ? "Your test receipt" : record?.action === "claimBadge" ? "Your badge receipt" : "Your registration receipt"}>
      {record ? <ReceiptResult record={record} status={status} check={check} inspect={inspect} />
        : <p>Your wallet is registered. A transaction made through the Guide will appear in your activity.</p>}
      {showPlayground && <TestAllowance status={status} />}
      {canRepeat && (
        <>
          <PayerNotice status={status} />
          <button type="button" className="button button-primary" disabled={disabled} onClick={() => void check.sponsor("runTest")}>
            {runLabel} <ArrowRight size={16} aria-hidden="true" />
          </button>
        </>
      )}
      {testUnavailable && (
        <>
          {!check.readError && <p>{status?.actions.find((action) => action.id === "runTest")?.reason ?? "Sponsorship is temporarily unavailable."}</p>}
          <button type="button" className="button button-secondary" onClick={() => void check.refresh()}>Check wallet status</button>
        </>
      )}
      {canClaim && <button type="button" className="button button-primary" disabled={disabled} onClick={() => void check.sponsor("claimBadge")}>Sign and claim badge</button>}
    </GuidePanel>
  );
}

export function focusGuideStep(block: ScrollLogicalPosition = "start") {
  const heading = document.getElementById("guide-current");
  if (!heading?.getClientRects().length) return;
  heading.focus({ preventScroll: true });
  heading.scrollIntoView({ block });
}

export function OnboardingGuide({ check, connect, explorer, visible, proof }: {
  check: OnboardingCheck;
  connect(mode: "create" | "menu"): void;
  explorer: string;
  visible: boolean;
  proof?: ReactNode;
}) {
  const { wallet, config, configError } = useWallet();
  const { status, history, wrongNetwork, busy, error, readError, submitted } = check;
  const warmup = config?.sponsorshipMode === "faucet-warmup";
  const showPlayground = warmup && !!config.playground;
  const ready = !!config?.configured && !!status?.configured && !readError;
  const canSpend = ready && status.active && status.eligibility === "eligible" && (!status.activation || status.activation.phase === "complete");
  const canRun = canSpend && !!status.playground?.remaining && !!status.actions.find((action) => action.id === "runTest")?.eligible;
  const canClaim = !warmup && canSpend && !!status.actions.find((action) => action.id === "claimBadge")?.eligible;
  const latest = (action: TransactionRecord["action"]) => history.find((record) => record.action === action && record.status === "pending")
    ?? (submitted?.action === action ? submitted : history.find((record) => record.action === action));
  const registration = latest("register");
  const test = latest("runTest");
  const current = !wallet ? "wallet" : !status?.registered || registration?.status === "pending" ? "join"
    : showPlayground && !test ? "test" : "receipt";
  const visibleSteps = steps.filter(({ id }) => showPlayground || id !== "test");
  const currentIndex = visibleSteps.findIndex(({ id }) => id === current);
  const receipt = showPlayground ? test : latest("claimBadge") ?? registration;
  const [selection, setSelection] = useState<{ hash: TransactionRecord["hash"]; wallet: typeof wallet; opener: Element | null }>();
  const inspected = selection?.wallet === wallet ? history.find((record) => record.hash === selection.hash) : undefined;
  const panel = useRef<HTMLDivElement>(null);
  const stage = current === "join" ? registration?.status ?? status?.activation?.phase ?? status?.eligibility
    : current === "receipt" ? receipt?.status : undefined;
  const stepKey = `${current}:${stage ?? ""}`;
  const previousStep = useRef(stepKey);
  const setupIssue = configError ?? (config && !config.configured ? "Sponsor setup is incomplete. An Atlantic deployment is required to submit actions." : null);

  useEffect(() => {
    const changed = previousStep.current !== stepKey;
    previousStep.current = stepKey;
    const focused = document.activeElement;
    if (visible && changed && (focused === document.body || panel.current?.contains(focused))) focusGuideStep("nearest");
  }, [stepKey, visible]);

  function inspect(record: TransactionRecord) {
    setSelection({ hash: record.hash, wallet, opener: document.activeElement });
  }

  return (
    <div className="guide-layout">
      <nav className="step-nav" aria-label="Onboarding steps">
        <ol data-with-test={showPlayground}>
          {visibleSteps.map(({ id, label }, index) => {
            const complete = index < currentIndex && (id !== "test" || test?.status === "confirmed");
            return (
              <li key={id} aria-current={id === current ? "step" : undefined} data-complete={complete}>
                <span className="step-marker" aria-hidden="true">{complete ? <Check size={14} /> : index + 1}</span>
                <span>{label}</span>
                {complete && <span className="visually-hidden">, complete</span>}
              </li>
            );
          })}
        </ol>
      </nav>
      <div className="panel guide-flow" ref={panel}>
        {current === "wallet" && (
          <GuidePanel title="Connect a signing wallet">
            <p>Create a test wallet in this browser, or connect a wallet extension that can sign Pharos native transactions on Atlantic.</p>
            <div className="guide-actions">
              <button className="button button-primary" type="button" onClick={() => connect("create")}>Create test wallet <ArrowRight size={17} aria-hidden="true" /></button>
              <button className="text-button" type="button" onClick={() => connect("menu")}>Other wallet options</button>
            </div>
          </GuidePanel>
        )}
        {current === "join" && <JoinStep key={wallet?.address} {...{ check, ready, warmup, showPlayground, registration, inspect, connect }} />}
        {current === "test" && <TestStep check={check} canRun={canRun} />}
        {current === "receipt" && <ReceiptStep {...{ status, check, inspect, showPlayground, canRun, canClaim }} record={receipt} />}
        {setupIssue && <p className="notice" role="status"><CircleAlert size={17} aria-hidden="true" /> {setupIssue}</p>}
        {busy && <p className="notice" role="status"><RefreshCw className="spinner" size={17} aria-hidden="true" /> {busy}</p>}
        {error && <p className="notice notice-error" role="alert"><CircleAlert size={17} aria-hidden="true" /> {error}</p>}
      </div>
      {wallet && (
        <details className="panel guide-details" key={wallet.address}>
          <summary><span>Wallet details</span><code>{shortAddress(wallet.address)}</code><ChevronDown size={16} aria-hidden="true" /></summary>
          <WalletSummary check={check} />
          {status?.activation && <ActivationLinks state={status.activation} explorer={explorer} />}
        </details>
      )}
      {wallet && !wrongNetwork && (
        <details className="panel guide-details" key={`activity-${wallet.address}`}>
          <summary>Wallet activity <ChevronDown size={16} aria-hidden="true" /></summary>
          <section className="history-panel" aria-label="Recent wallet transactions">
            <div className="history-head">
              <button type="button" className="icon-button" aria-label="Refresh transactions" onClick={() => void check.refresh()}><RefreshCw size={17} aria-hidden="true" /></button>
            </div>
            <ActivityTable history={history} explorer={explorer} onInspect={(hash) => { const record = history.find((entry) => entry.hash === hash); if (record) inspect(record); }} />
          </section>
        </details>
      )}
      {proof && (
        <details className="panel guide-details" id="finalized-registration">
          <summary>Verified example <ChevronDown size={16} aria-hidden="true" /></summary>
          {proof}
        </details>
      )}
      {inspected && <ReceiptDrawer key={inspected.hash} record={inspected} explorer={explorer} onClose={() => {
        if (!selection?.opener?.isConnected) focusGuideStep("nearest");
        setSelection(undefined);
      }} />}
    </div>
  );
}

function ActivationLinks({ state, explorer }: { state: ActivationState; explorer: string }) {
  const { fundingHash, sweepHash, enrollmentHash } = state;
  if (!fundingHash && !sweepHash && !enrollmentHash) return null;
  return (
    <div className="activation-links">
      {fundingHash && <TransactionLink hash={fundingHash} explorer={explorer}>Activation grant</TransactionLink>}
      {sweepHash && <TransactionLink hash={sweepHash} explorer={explorer}>Return transfer</TransactionLink>}
      {enrollmentHash && <TransactionLink hash={enrollmentHash} explorer={explorer}>Allowance grant</TransactionLink>}
    </div>
  );
}
