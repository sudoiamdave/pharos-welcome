"use client";

import { Copy, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { TransactionRecord } from "../lib/model";
import { actionLabel, feePayerLabel, TransactionLink, TransactionStatus } from "./activity";
import { phrs } from "./wallet-provider";

export function ReceiptDrawer({ record, explorer, onClose }: {
  record: TransactionRecord;
  explorer: string;
  onClose(): void;
}) {
  const drawer = useRef<HTMLDialogElement>(null);
  const [copyFeedback, setCopyFeedback] = useState("");
  const timestamp = record.timestamp === null ? undefined : new Date(record.timestamp * 1000);

  useEffect(() => {
    const node = drawer.current;
    if (node && !node.open) node.showModal();
    return () => node?.close();
  }, []);

  function close() {
    drawer.current?.close();
    onClose();
  }

  async function copyHash() {
    try {
      await navigator.clipboard.writeText(record.hash);
      setCopyFeedback("Hash copied.");
    } catch {
      setCopyFeedback("Select and copy the hash below.");
    }
  }

  return (
    <dialog ref={drawer} className="receipt-drawer" aria-labelledby="receipt-title" onCancel={(event) => { event.preventDefault(); close(); }}>
      <div className="receipt-head">
        <div><h2 id="receipt-title">Transaction receipt</h2><p className="muted">{actionLabel(record.action)}</p></div>
        <button className="icon-button" type="button" aria-label="Close receipt" onClick={close}><X size={20} aria-hidden="true" /></button>
      </div>
      <dl className="receipt-fields">
        <div><dt>Network</dt><dd>Atlantic testnet</dd></div>
        <div><dt>Transaction status</dt><dd><TransactionStatus status={record.status} /></dd></div>
        <div><dt>Fee payer</dt><dd>{feePayerLabel(record.payer)}</dd></div>
        {record.feeWei !== null && record.payer !== "unresolved" && <div><dt>Fee paid</dt><dd>{phrs(record.feeWei, 18)} PHRS</dd></div>}
        {record.blockNumber !== null && <div><dt>Block</dt><dd>{record.blockNumber}</dd></div>}
        {timestamp && <div><dt>Time</dt><dd><time dateTime={timestamp.toISOString()}>{timestamp.toISOString().replace("T", " ").replace(".000Z", " UTC")}</time></dd></div>}
        <div className="receipt-address"><dt>Wallet</dt><dd><code>{record.wallet}</code></dd></div>
        <div className="receipt-address"><dt>Transaction hash</dt><dd><code>{record.hash}</code></dd></div>
      </dl>
      {record.note && <p className="notice">{record.note}</p>}
      <div className="receipt-actions">
        <button className="button button-secondary button-small" type="button" onClick={copyHash}><Copy size={16} aria-hidden="true" /> Copy hash</button>
        <TransactionLink hash={record.hash} explorer={explorer}>Open in Atlantic Explorer</TransactionLink>
      </div>
      {copyFeedback && <p className="inline-feedback" role="status">{copyFeedback}</p>}
    </dialog>
  );
}
