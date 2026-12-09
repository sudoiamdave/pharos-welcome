"use client";

import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPublicClient, formatUnits, http } from "viem";
import { sponsorAbi } from "../lib/contracts";
import type { AdminData } from "../lib/model";
import { atlantic } from "../lib/network";
import type { PolicyChange } from "./policy-controls";
import { phrs } from "./wallet-provider";

type Quota = readonly [limit: number, used: number, allocationWei: bigint, reservedWei: bigint, enabled: boolean];
type Rule = readonly [gas: bigint, price: bigint, enabled: boolean];
type ContractValues = { quota: Quota } | { rule: Rule } | { unavailable: true };
type ReviewRow = readonly [label: string, current: string, proposed: string];

const unknown = "Unavailable";
const enabled = (value: boolean) => value ? "Enabled" : "Disabled";
const gwei = (value: bigint | string) => `${formatUnits(BigInt(value), 9)} gwei`;
const native = (value: bigint | string) => `${phrs(String(value), 18)} PHRS`;

function reviewRows(change: PolicyChange, data: AdminData, values: ContractValues | undefined): ReviewRow[] {
  const quota = values && "quota" in values ? values.quota : undefined;
  const rule = values && "rule" in values ? values.rule : undefined;
  switch (change.method) {
    case "pause":
      return [["Sponsorship", data.paused ? "Paused" : "Enabled", change.paused ? "Paused" : "Enabled"]];
    case "rule":
      return [
        ["Gas limit", rule ? rule[0].toString() : unknown, change.gas.toString()],
        ["Fee per gas", rule ? gwei(rule[1]) : unknown, gwei(change.price)],
        ["Rule status", rule ? enabled(rule[2]) : unknown, enabled(change.enabled)],
      ];
    case "grant":
      return [
        ["Attempt limit", quota ? String(quota[0]) : unknown, quota ? String(quota[0] + change.attempts) : `+${change.attempts} attempts`],
        ["Reserved exposure", quota ? native(quota[3]) : unknown, quota ? native(quota[3] + change.allocation) : `+${native(change.allocation)}`],
      ];
    case "wallet":
      return [["Wallet access", quota ? (quota[0] ? enabled(quota[4]) : "No allowance") : unknown, enabled(change.enabled)]];
    case "budgets":
      return [["Global cap", native(data.globalBudgetWei), native(change.global)], ["Demo cap", native(data.demoBudgetWei), native(change.demo)]];
    case "fee":
      return [["Registry fee cap", gwei(data.feeCapWei), gwei(change.price)]];
    case "fund":
      return [["Locked vault balance", native(data.lockedWei), native(BigInt(data.lockedWei) + change.amount)]];
  }
}

export function PolicyReview({ change, data, rpcUrl, onClose, onConfirm }: {
  change: PolicyChange;
  data: AdminData;
  rpcUrl: string;
  onClose(): void;
  onConfirm(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [values, setValues] = useState<ContractValues>();
  const [snapshot] = useState(data);
  const lookup = change.method === "rule" || change.method === "grant" || change.method === "wallet";
  const loading = lookup && !values;

  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
    return () => node?.close();
  }, []);

  useEffect(() => {
    if (change.method !== "rule" && change.method !== "grant" && change.method !== "wallet") return;
    let active = true;
    const client = createPublicClient({ chain: atlantic, transport: http(rpcUrl, { timeout: 6_000, retryCount: 0 }) });
    const request = { address: snapshot.sponsor, abi: sponsorAbi, blockNumber: BigInt(snapshot.finalizedBlock) } as const;
    const read = change.method === "rule"
      ? client.readContract({ ...request, functionName: "rules", args: [change.target, change.selector] }).then((rule) => ({ rule }))
      : client.readContract({ ...request, functionName: "quotas", args: [change.wallet] }).then((quota) => ({ quota }));
    void read.then((current) => { if (active) setValues(current); })
      .catch(() => { if (active) setValues({ unavailable: true }); });
    return () => { active = false; };
  }, [change, rpcUrl, snapshot]);

  function close() {
    dialog.current?.close();
    onClose();
  }

  return (
    <dialog ref={dialog} className="wallet-dialog policy-review" aria-labelledby="policy-review-title" onCancel={(event) => { event.preventDefault(); close(); }}>
      <div className="receipt-head">
        <h2 id="policy-review-title">Review policy change</h2>
        <button className="icon-button" type="button" aria-label="Close policy review" onClick={close}><X size={20} aria-hidden="true" /></button>
      </div>
      <p className="muted">Current values are from finalized block {snapshot.finalizedBlock}. Confirm to open your owner wallet.</p>
      <div className="policy-targets">
        <p>Sponsor <code>{snapshot.sponsor}</code></p>
        {"wallet" in change && <p>Wallet <code>{change.wallet}</code></p>}
        {change.method === "rule" && <p>Target <code>{change.target}</code> <code>{change.selector}</code></p>}
      </div>
      {loading ? <p className="notice" role="status">Reading current policy from Atlantic…</p> : (
        <table className="policy-review-table">
          <thead><tr><th scope="col">Setting</th><th scope="col">Current</th><th scope="col">Proposed</th></tr></thead>
          <tbody>{reviewRows(change, snapshot, values).map(([label, current, proposed]) => (
            <tr key={label}><th scope="row">{label}</th><td>{current}</td><td>{proposed}</td></tr>
          ))}</tbody>
        </table>
      )}
      {values && "unavailable" in values && <p className="notice" role="status">Atlantic could not provide the current values.</p>}
      <div className="receipt-actions">
        <button className="button button-secondary" type="button" onClick={close}>Cancel</button>
        <button className="button button-primary" type="button" disabled={loading} onClick={() => { dialog.current?.close(); onConfirm(); }}>Confirm in wallet</button>
      </div>
    </dialog>
  );
}
