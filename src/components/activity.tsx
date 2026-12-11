import { ArrowUpRight, Clock3, History } from "lucide-react";
import type { TransactionRecord } from "../lib/model";
import { FAUCET_SPONSOR } from "../lib/network";
import { phrs, shortAddress } from "./wallet-provider";

const actionLabels: Record<TransactionRecord["action"], string> = {
  register: "Register wallet",
  claimBadge: "Claim welcome badge",
  runTest: "Run contract test",
  other: "Sponsor policy call",
};

const statusLabels: Record<TransactionRecord["status"], string> = {
  pending: "Pending",
  confirmed: "Confirmed",
  failed: "Failed",
  rejected: "Rejected",
};

export function actionLabel(action: TransactionRecord["action"]) {
  return actionLabels[action];
}

export function TransactionStatus({ status }: { status: TransactionRecord["status"] }) {
  return (
    <span className={`transaction-status status-${status}`}>
      {status === "pending" && <Clock3 size={13} aria-hidden="true" />}
      {statusLabels[status]}
    </span>
  );
}

export function feePayerLabel({ payer, sponsorshipPayer, status }: TransactionRecord) {
  if (payer === "sponsor") return sponsorshipPayer?.toLowerCase() === FAUCET_SPONSOR ? "FaucetSponsor" : "Sponsor";
  if (payer === "sender") return "Wallet";
  return status === "rejected" ? "No finalized receipt" : "Awaiting fee attribution";
}

export function TransactionLink({ hash, explorer, children }: {
  hash: string;
  explorer: string;
  children?: React.ReactNode;
}) {
  return (
    <a className="transaction-link" href={`${explorer.replace(/\/$/, "")}/tx/${hash}`} target="_blank" rel="noreferrer" title={hash}>
      {children ?? <code>{shortAddress(hash)}</code>} <ArrowUpRight size={14} aria-hidden="true" />
      <span className="visually-hidden"> (opens in a new tab)</span>
    </a>
  );
}

export function ActivityTable({ history, explorer, includeWallet = false, onInspect }: {
  history: TransactionRecord[];
  explorer: string;
  includeWallet?: boolean;
  onInspect?(hash: TransactionRecord["hash"]): void;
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
    <div className="table-scroll" tabIndex={0} role="region" aria-label="Transaction table">
      <table className="data-table">
        <thead><tr><th scope="col">Action</th>{includeWallet && <th scope="col">Wallet</th>}<th scope="col">Status</th><th scope="col">Fee payer</th><th scope="col">Transaction</th></tr></thead>
        <tbody>
          {history.map((entry) => (
            <tr key={entry.hash}>
              <th scope="row">{actionLabels[entry.action]}</th>
              {includeWallet && <td><code title={entry.wallet}>{shortAddress(entry.wallet)}</code></td>}
              <td><TransactionStatus status={entry.status} /></td>
              <td>
                <span>{feePayerLabel(entry)}</span>
                {entry.payer !== "unresolved" && entry.feeWei !== null && <small>{phrs(entry.feeWei, 18)} PHRS</small>}
              </td>
              <td>{onInspect
                ? <button type="button" className="inline-button" onClick={() => onInspect(entry.hash)} aria-label={`View receipt for ${actionLabel(entry.action)}, ${shortAddress(entry.hash)}`}><code>{shortAddress(entry.hash)}</code></button>
                : <TransactionLink hash={entry.hash} explorer={explorer} />}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
