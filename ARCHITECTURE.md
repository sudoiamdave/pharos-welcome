# Architecture

The browser creates or unlocks a dedicated Atlantic wallet. A wallet signature establishes an app session. The server checks activation, available policy, and registration state on Atlantic. It can fund one invited fresh wallet and allocate its demo allowance. The browser signs each user transaction. The server validates its exact quote and relays the signed bytes.

The public landing page uses a scroll-scrubbed desktop scene with stills for phones, reduced motion, and unavailable media. The action carousel links to the Guide and sponsor console. The visual stage loads independently of wallet connection and transaction status.

## Sponsor contract

| Interface | Purpose |
| --- | --- |
| `willPay(PaymentContext)` | The eight-field Pharos callback at selector `0x1e0cf379`. Validates caller, chain, single zero-value call, target, selector, fee parameters, nonce, and issuer voucher. Debits one attempt and the maximum signed fee exposure in the same state transition. |
| `canPay(PaymentContext)` | Read-only policy preview. The node makes the final transaction and funding decision. |
| `rules`, `quotas`, `usedNonces` | Current eligible call limits, original allocation, unused exposure, and consumed authorization nonces. |
| `grantQuota`, `enrollDemo` | The owner grants reserved wallet quotas. The demo operator can enroll one wallet at a time inside the demo budget. |
| `setRule`, `setBudgets`, `setWalletEnabled`, `setPaused` | Owner controls for individual rules, cap partitions, wallet eligibility, and the whole sponsor. |

The global cap limits lifetime allocated maximum exposure. The owner and demo buckets reserve capacity independently. An approval consumes exposure calculated as gas limit times maximum fee per gas. Fee settlement is a separate chain operation and drives the actual expenditure metric. An application failure after approval can still cost quota and sponsor fees.

With the draft's sender-as-caller configuration, a correctly vouched self-paid call can consume the calling wallet's existing allocation. The voucher binds the authenticated sender, exact destination and calldata, sender nonce, gas, both fees, expiry, chain, and sponsor. Reserved allocations limit a wallet's effect to its own allowance. The pilot records the live caller before deployment is accepted.

`WelcomeOnboarding` records registration and welcome badge flags for the original caller. An ordinary call can also register. A wallet's onboarding state comes from the contract and a claim of sponsorship comes from transaction evidence.

## App and API

| Route | Operation |
| --- | --- |
| `GET /api/config` and `GET /api/wallet` | Public deployment metadata, wallet status, actions, and indexed history. |
| `POST /api/auth/challenge`, `POST /api/auth/session`, `POST /api/auth/logout` | One-time wallet proof and HTTP-only session cookies. |
| `POST /api/enroll` and `POST /api/activation/sweep` | Invite binding, durable operator funding and enrollment, exact 21,000-gas sweep validation, and activation confirmation. |
| `POST /api/sponsor/prepare` and `POST /api/sponsor/broadcast` | Live preflight, short-lived signed voucher, exact envelope matching, and idempotent submission. |
| `GET /api/transaction` and `GET /api/admin` | Canonical transaction status and owner-authorized sponsorship reporting. |
| `GET /api/cron/indexer` | Secret-authenticated catch-up for finalized receipts and queued operations. |

Persist sessions, invites, signed outbox entries, indexed receipts, and chain cursors in a MongoDB replica set, using a shared MongoDB Atlas database in hosted environments. MongoDB transactions enforce one-time sign-in and invite reservations. A unique partial index reserves each pending wallet nonce. TTL indexes expire sessions, challenges, quotes, and rate-limit windows. Polling requests and the scheduled endpoint trigger short indexer runs. The worker acquires a shared lease, checks it before committing progress, and leaves cursors for the next invocation. The local unlock key remains in browser memory. Operator and issuer keys live in the server configuration. The owner signs policy writes through their wallet. Validate `APP_ORIGIN` for writes, session expiry and action ownership at the routes, and all calls again at the contract.

The opt-in campaign warmup uses FaucetSponsor for one registration per invite. It reuses the activation grant, sweep, signing, and outbox. Each quote binds to the connected wallet because FaucetSponsor uses empty payer data. A fresh quote can renew a definitively refused submission within the retry cap. Canonically indexed outcomes are terminal.

## Fee attribution

Index finalized approval and onboarding events and check their transactions. An approval log in a native envelope with the expected payer associates the callback with its receipt. Sum receipt `gasUsed × effectiveGasPrice` per block and reconcile the registry's historical balance and other recorded movements before adding exact sponsor expenditure. An account balance change in an isolated block can establish a sender-paid rejection. Mark ambiguous fees as unresolved. Store chain-derived evidence and the index cursor so the dashboard can report data freshness.

The browser confirms registration or badge success on a finalized transaction with the matching action event. An activated wallet can then read the contract directly, refresh its allowance, and independently inspect the receipt on Atlantic Explorer.

Campaign warmup attribution reconciles all verified FaucetSponsor approvals in the receipt block. WelcomeSponsor's spending totals use its own reconciled charges.
