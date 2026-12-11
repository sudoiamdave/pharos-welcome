"use client";

import { Copy, LogOut, WalletCards } from "lucide-react";
import { useState } from "react";
import type { WalletStatus } from "../lib/model";
import type { useOnboarding } from "./use-onboarding";
import { phrs, shortAddress, useWallet } from "./wallet-provider";

export const eligibilityLabels: Record<WalletStatus["eligibility"], string> = {
  setup: "Setup required",
  "activation-required": "Activation required",
  "invite-required": "Invite required",
  eligible: "Eligible",
  exhausted: "Allowance used",
  unavailable: "Sponsorship unavailable",
};

export function WalletSummary({ check, horizontal = false }: { check: ReturnType<typeof useOnboarding>; horizontal?: boolean }) {
  const { wallet, disconnect, switchBrowserNetwork } = useWallet();
  const [feedback, setFeedback] = useState("");
  const { status, wrongNetwork, readError } = check;
  const warmup = status?.sponsorshipMode === "faucet-warmup";
  const registrationLocked = warmup && status.eligibility === "activation-required" && status.limit === 0;

  async function copyAddress() {
    if (!wallet) return;
    try {
      await navigator.clipboard.writeText(wallet.address);
      setFeedback("Wallet address copied.");
    } catch {
      setFeedback("Copy the full address from your wallet.");
    }
  }

  async function switchNetwork() {
    try {
      await switchBrowserNetwork();
      setFeedback("");
    } catch {
      setFeedback("Switch to Pharos Atlantic Testnet in your wallet, then try again.");
    }
  }

  return (
    <section className={horizontal ? "panel wallet-summary wallet-summary-horizontal" : "panel wallet-summary"} aria-labelledby="wallet-title">
      <div className="wallet-identity">
        <div className="panel-head">
          <span className="action-icon"><WalletCards size={20} aria-hidden="true" /></span>
          <h2 id="wallet-title">Your wallet</h2>
        </div>
        {wallet ? (
          <div className="wallet-address-row">
            <code title={wallet.address}>{shortAddress(wallet.address)}</code>
            <button className="icon-button copy-button" type="button" onClick={copyAddress} aria-label="Copy wallet address"><Copy size={16} aria-hidden="true" /></button>
          </div>
        ) : <p className="muted wallet-disconnected">No wallet connected</p>}
      </div>
      <dl className="wallet-metrics">
        <div><dt>Network</dt><dd className={wrongNetwork ? "tone-warning" : undefined}>{wrongNetwork ? "Wrong network" : "Atlantic testnet"}</dd></div>
        <div>
          <dt>Native balance</dt>
          <dd>{status?.balanceWei != null ? <span className="wallet-number">{phrs(status.balanceWei)} <span>PHRS</span></span> : "—"}</dd>
        </div>
        <div>
          <dt>Sponsorship</dt>
          <dd>{wrongNetwork ? "Switch network" : readError ? "Check unavailable" : status ? eligibilityLabels[status.eligibility] : wallet ? "Checking…" : "—"}</dd>
        </div>
        <div>
          <dt>{warmup ? "Registrations remaining" : "Allowance remaining"}</dt>
          <dd>{status && !readError && status.configured ? (
            registrationLocked ? "Available after activation" : (
              <span className="wallet-number">{status.remaining} <span>of {status.limit} {warmup ? "registrations" : "actions"}</span></span>
            )
          ) : "—"}</dd>
        </div>
      </dl>
      {wallet && (
        <div className="wallet-footer">
          {wrongNetwork && <button type="button" className="button button-secondary button-small" onClick={switchNetwork}>Switch to Atlantic</button>}
          <button type="button" className="text-button" onClick={() => { disconnect(); setFeedback(""); }}><LogOut size={15} aria-hidden="true" /> Disconnect</button>
        </div>
      )}
      {feedback && wallet && <p className="inline-feedback" role="status">{feedback}</p>}
    </section>
  );
}
