"use client";

import { ChevronDown, Database, ListChecks, Pause, Play, SlidersHorizontal, UsersRound } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { getAddress, parseUnits, type Address, type Hex } from "viem";
import { actionFunctions } from "../lib/contracts";
import type { AdminData } from "../lib/model";
import { phrs, shortAddress } from "./wallet-provider";

export type PolicyChange =
  | { method: "pause"; paused: boolean }
  | { method: "rule"; target: Address; selector: Hex; gas: bigint; price: bigint; enabled: boolean }
  | { method: "grant"; wallet: Address; attempts: number; allocation: bigint }
  | { method: "wallet"; wallet: Address; enabled: boolean }
  | { method: "budgets"; global: bigint; demo: bigint }
  | { method: "fee"; price: bigint }
  | { method: "fund"; amount: bigint };

type PolicyReviewRequest = (change: PolicyChange, onConfirmed?: () => void) => void;
const uint64 = (1n << 64n) - 1n;
const uint256 = (1n << 256n) - 1n;

function field(form: FormData, name: string) {
  return String(form.get(name) ?? "").trim();
}

function amount(form: FormData, name: string, decimals: number, allowZero = false) {
  const value = field(form, name);
  const pattern = decimals ? new RegExp(`^[0-9]{1,78}(?:\\.[0-9]{1,${decimals}})?$`) : /^[0-9]{1,78}$/;
  if (!pattern.test(value)) throw new Error("Enter a number in the requested units.");
  const parsed = parseUnits(value, decimals);
  if (parsed > uint256 || (!allowZero && parsed === 0n)) throw new Error("Enter a supported amount.");
  return parsed;
}

function address(form: FormData, name: string) {
  try {
    const parsed = getAddress(field(form, name));
    if (parsed === "0x0000000000000000000000000000000000000000") throw new Error();
    return parsed;
  } catch { throw new Error("Enter a valid wallet or contract address."); }
}

function selector(form: FormData): Hex {
  const value = field(form, "selector");
  if (!/^0x[a-fA-F0-9]{8}$/.test(value)) throw new Error("Enter a four-byte function selector.");
  return value.toLowerCase() as Hex;
}

function PolicyForm({ children, busy, label, parse, onChange }: {
  children: ReactNode;
  busy: boolean;
  label: string;
  parse(data: FormData): PolicyChange;
  onChange: PolicyReviewRequest;
}) {
  const [error, setError] = useState("");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const form = event.currentTarget;
    try {
      const change = parse(new FormData(form));
      onChange(change, () => form.reset());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Check the form and try again.");
    }
  }
  return (
    <form className="policy-form" onSubmit={submit}>
      <fieldset disabled={busy}>
        {children}
        <button className="button button-secondary button-small" type="submit">{label}</button>
      </fieldset>
      {error && <p className="form-error" role="alert">{error}</p>}
    </form>
  );
}

function decimalInput(name: string, decimals = true) {
  return <input name={name} type="text" inputMode={decimals ? "decimal" : "numeric"} maxLength={80} required />;
}

export function PolicyControls({ data, busy, onChange, onboardingAddress }: {
  data: AdminData;
  busy: boolean;
  onChange: PolicyReviewRequest;
  onboardingAddress?: Address | null;
}) {
  return (
    <section className="panel policy-panel" aria-labelledby="policy-title">
      <div className="policy-title">
        <div>
          <h2 id="policy-title">Sponsorship policies</h2>
          <p className="muted">Policy updates are signed by the sponsor owner on Atlantic.</p>
        </div>
        <button className="button button-secondary button-small" disabled={busy} type="button" onClick={() => onChange({ method: "pause", paused: !data.paused })}>
          {data.paused ? <Play size={15} aria-hidden="true" /> : <Pause size={15} aria-hidden="true" />} {data.paused ? "Resume sponsor" : "Pause sponsor"}
        </button>
      </div>
      <details className="policy-section">
        <summary><ListChecks size={18} aria-hidden="true" /> Eligible contracts and functions <ChevronDown className="disclosure-arrow" size={17} aria-hidden="true" /></summary>
        <div className="policy-content">
          {data.rules.length > 0 ? (
            <div className="table-scroll">
              <table className="data-table">
                <thead><tr><th scope="col">Target</th><th scope="col">Selector</th><th scope="col">Gas / fee cap</th><th scope="col">Status</th></tr></thead>
                <tbody>{data.rules.map((entry) => (
                  <tr key={`${entry.target.toLowerCase()}:${entry.selector}`}>
                    <td><code title={entry.target}>{shortAddress(entry.target)}</code></td>
                    <td><code>{entry.selector}</code></td>
                    <td>{BigInt(entry.gasLimit).toLocaleString()} gas<small>{phrs(entry.feeCapWei, 12)} PHRS per gas</small></td>
                    <td>{entry.enabled ? "Enabled" : "Disabled"}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <p className="muted">No rules are indexed yet.</p>}
          <PolicyForm busy={busy} label="Save action rule" onChange={onChange} parse={(form) => {
            const gas = amount(form, "gas", 0);
            const price = amount(form, "fee", 9);
            if (gas > uint64 || price > uint64) throw new Error("The gas and fee cap must fit uint64.");
            return { method: "rule", target: address(form, "target"), selector: selector(form), gas, price, enabled: field(form, "enabled") === "true" };
          }}>
            <label>Target contract<input name="target" placeholder="0x…" maxLength={42} defaultValue={onboardingAddress ?? undefined} required /></label>
            <label>Function selector<input name="selector" placeholder={actionFunctions.register.selector} maxLength={10} required /></label>
            <label>Maximum gas{decimalInput("gas", false)}</label>
            <label>Maximum fee per gas (gwei){decimalInput("fee")}</label>
            <label>Rule status<select name="enabled"><option value="true">Enabled</option><option value="false">Disabled</option></select></label>
          </PolicyForm>
        </div>
      </details>
      <details className="policy-section">
        <summary><UsersRound size={18} aria-hidden="true" /> Wallet allowances <ChevronDown className="disclosure-arrow" size={17} aria-hidden="true" /></summary>
        <div className="policy-content">
          <PolicyForm busy={busy} label="Reserve allowance" onChange={onChange} parse={(form) => {
            const limit = amount(form, "attempts", 0);
            if (limit > 4_294_967_295n) throw new Error("Enter a supported attempt count.");
            return { method: "grant", wallet: address(form, "wallet"), attempts: Number(limit), allocation: amount(form, "allocation", 18) };
          }}>
            <label>Wallet address<input name="wallet" placeholder="0x…" maxLength={42} required /></label>
            <label>Sponsored attempts{decimalInput("attempts", false)}</label>
            <label>Reserved exposure (PHRS){decimalInput("allocation")}</label>
          </PolicyForm>
          <PolicyForm busy={busy} label="Save wallet access" onChange={onChange} parse={(form) => ({
            method: "wallet", wallet: address(form, "wallet"), enabled: field(form, "enabled") === "true",
          })}>
            <label>Wallet address<input name="wallet" placeholder="0x…" maxLength={42} required /></label>
            <label>Wallet access<select name="enabled"><option value="true">Enabled</option><option value="false">Disabled</option></select></label>
          </PolicyForm>
        </div>
      </details>
      <details className="policy-section">
        <summary><SlidersHorizontal size={18} aria-hidden="true" /> Reservation and fee caps <ChevronDown className="disclosure-arrow" size={17} aria-hidden="true" /></summary>
        <div className="policy-content">
          <p className="muted">{phrs(data.allocatedWei)} of {phrs(data.globalBudgetWei)} PHRS reserved globally. {phrs(data.demoAllocatedWei)} of {phrs(data.demoBudgetWei)} PHRS reserved for demo wallets.</p>
          <PolicyForm busy={busy} label="Save budget caps" onChange={onChange} parse={(form) => {
            const global = amount(form, "global", 18);
            const demo = amount(form, "demo", 18, true);
            if (demo > global) throw new Error("The demo cap must fit within the global cap.");
            return { method: "budgets", global, demo };
          }}>
            <label>Global exposure cap (PHRS){decimalInput("global")}</label>
            <label>Demo exposure cap (PHRS){decimalInput("demo")}</label>
          </PolicyForm>
          <PolicyForm busy={busy} label="Save registry fee cap" onChange={onChange} parse={(form) => ({ method: "fee", price: amount(form, "fee", 9) })}>
            <label>Registry fee cap (gwei){decimalInput("fee")}</label>
          </PolicyForm>
        </div>
      </details>
      <details className="policy-section">
        <summary><Database size={18} aria-hidden="true" /> Sponsor vault <ChevronDown className="disclosure-arrow" size={17} aria-hidden="true" /></summary>
        <div className="policy-content">
          <p className="muted">Deposit PHRS from your owner wallet into the Sponsor Registry vault.</p>
          <PolicyForm busy={busy} label="Fund sponsor vault" onChange={onChange} parse={(form) => ({ method: "fund", amount: amount(form, "fund", 18) })}>
            <label>Deposit (PHRS){decimalInput("fund")}</label>
          </PolicyForm>
        </div>
      </details>
    </section>
  );
}
