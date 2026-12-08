import { ArrowUpRight, Clock3, History } from "lucide-react";
import type { ActionId, TransactionRecord } from "../lib/model";
import { phrs, shortAddress } from "./wallet-provider";

const actionLabels: Record<TransactionRecord["action"], string> = {
  register: "Register my wallet",
  claimBadge: "Claim welcome badge",
  other: "Sponsor policy call",
};

const statusLabels: Record<TransactionRecord["status"], string> = {
  pending: "Pending",
  confirmed: "Confirmed",
  failed: "Failed",
  rejected: "Rejected",
};

export function actionLabel(action: ActionId) {
  return actionLabels[action];
}

export function TransactionLink({ hash, explorer, children }: {
  hash: string;
  explorer: string;
  children?: React.ReactNode;
}) {
  return (
    <a className="transaction-link" href={`${explorer.replace(/\/$/, "")}/tx/${hash}`} target="_blank" rel="noreferrer" title={hash}>
      {children ?? <code>{shortAddress(hash)}</code>} <ArrowUpRight size={14} aria-hidden="true" />
      <span className="visually-hidden"> on Atlantic explorer</span>
    </a>
  );
}

export function ActivityTable({ history, explorer, includeWallet = false }: {
  history: TransactionRecord[];
  explorer: string;
  includeWallet?: boolean;
}) {
  if (history.length === 0) {
    return (
      <div className="activity-empty">
        <span className="action-icon"><History size={19} aria-hidden="true" /></span>
        <div><strong>No transactions yet</strong><p>Transactions and explorer links will appear here after submission.</p></div>
      </div>
    );
  }

  return (
    <div className="table-scroll">
      <table className="data-table">
        <thead><tr><th scope="col">Action</th>{includeWallet && <th scope="col">Wallet</th>}<th scope="col">Status</th><th scope="col">Fee payer</th><th scope="col">Transaction</th></tr></thead>
        <tbody>
          {history.map((entry) => (
            <tr key={entry.hash}>
              <th scope="row">{actionLabels[entry.action]}</th>
              {includeWallet && <td><code title={entry.wallet}>{shortAddress(entry.wallet)}</code></td>}
              <td><span className={`transaction-status status-${entry.status}`}>{entry.status === "pending" && <Clock3 size={12} aria-hidden="true" />}{statusLabels[entry.status]}</span>{entry.note && <small>{entry.note}</small>}</td>
              <td>
                <span>{entry.payer === "sponsor" ? "Sponsor" : entry.payer === "sender" ? "Wallet" : "Unverified"}</span>
                {entry.payer !== "unresolved" && entry.feeWei !== null && <small>{phrs(entry.feeWei)} PHRS</small>}
              </td>
              <td><TransactionLink hash={entry.hash} explorer={explorer} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
