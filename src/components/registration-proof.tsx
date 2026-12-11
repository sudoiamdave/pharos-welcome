import { ArrowUpRight, CircleCheck } from "lucide-react";
import { formatEther } from "viem";
import evidence from "../../evidence/atlantic-browser-warmup.json";
import styles from "./registration-proof.module.css";

export function RegistrationProof() {
  const { registration } = evidence;
  if (evidence.status !== "verified" || evidence.mode !== "hosted-warmup-registration" || registration.receipt.status !== "0x1") return null;

  return (
    <section className={`panel ${styles.proof}`} id="finalized-registration" aria-labelledby="registration-proof-title">
      <div className={styles.overview}>
        <span className={`action-icon ${styles.icon}`}><CircleCheck size={20} aria-hidden="true" /></span>
        <div>
          <h2 id="registration-proof-title">Finalized registration</h2>
          <p>FaucetSponsor paid the fee when a fresh wallet registered through this Guide.</p>
        </div>
      </div>
      <dl className={styles.facts}>
        <div><dt>Balance before</dt><dd>{formatEther(BigInt(registration.senderBefore))} PHRS</dd></div>
        <div><dt>Balance after</dt><dd>{formatEther(BigInt(registration.senderAfter))} PHRS</dd></div>
        <div><dt>Transaction type</dt><dd><code>{registration.transaction.type}</code></dd></div>
        <div><dt>Fee paid</dt><dd>{formatEther(BigInt(registration.feeWei))} PHRS</dd></div>
      </dl>
      <a className={`button button-secondary button-small ${styles.receipt}`} href={registration.explorer} target="_blank" rel="noreferrer">
        View Atlantic receipt <ArrowUpRight size={16} aria-hidden="true" />
      </a>
    </section>
  );
}
