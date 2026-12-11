# Architecture

The browser creates or unlocks a dedicated Atlantic wallet. A wallet signature establishes an app session. The server checks activation, available policy, and registration state on Atlantic. Public FaucetSponsor mode lets a fresh wallet request activation. The private WelcomeSponsor demo binds an invite and allocates a demo allowance. The browser signs each user transaction. The server validates its exact quote and relays the signed bytes.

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

`SponsoredPlayground` binds to a `WelcomeOnboarding` deployment at creation. Each `runTest()` call checks `registered(msg.sender)` and the wallet's three-call cap, increments `actionsUsed`, and emits `TestRun(wallet, count)` in the same transaction. Ordinary calls are subject to the same gate and cap. FaucetSponsor's existing policy decides whether to cover the transaction fee.

## App and API

| Route | Operation |
| --- | --- |
| `GET /api/config` and `GET /api/wallet` | Public deployment metadata, wallet status, actions, and indexed history. |
| `POST /api/auth/challenge`, `POST /api/auth/session`, `POST /api/auth/logout` | One-time wallet proof and HTTP-only session cookies. |
| `POST /api/enroll` and `POST /api/activation/sweep` | Public activation or private invite binding, durable operator funding and enrollment, exact 21,000-gas return validation, and activation confirmation. |
| `POST /api/sponsor/prepare` and `POST /api/sponsor/broadcast` | Live preflight, WelcomeSponsor voucher issuance, exact envelope matching, and idempotent submission. |
| `GET /api/transaction` and `GET /api/admin` | Canonical transaction status and owner-authorized sponsorship reporting. |
| `GET /api/cron/indexer` | Secret-authenticated catch-up for finalized receipts and queued operations. |

Persist sessions, invites, signed outbox entries, indexed receipts, and chain cursors in a MongoDB replica set, using a shared MongoDB Atlas database in hosted environments. MongoDB transactions enforce one-time sign-in and invite reservations. A unique partial index reserves each pending wallet nonce. TTL indexes expire sessions, challenges, quotes, and rate-limit windows. Polling requests and the scheduled endpoint trigger short indexer runs. The worker acquires a shared lease, checks it before committing progress, and leaves cursors for the next invocation. The local unlock key remains in browser memory. Operator and issuer keys live in the server configuration. The owner signs policy writes through their wallet. Validate `APP_ORIGIN` for writes, session expiry and action ownership at the routes, and all calls again at the contract.

Public warmup uses FaucetSponsor for one registration per eligible Atlantic EOA. Already-active, unregistered wallets go straight to a quote at their current PHRS balance. A fresh wallet requests an operator grant through its signed-in session, then signs an exact balance return. The server confirms the return and zero PHRS balance before allowing registration.

The grant reservation runs in a MongoDB transaction against the operator's balance at a known Atlantic block. It budgets the new grant and maximum transfer fee alongside unsettled funding reservations. The operator nonce at that block identifies transfers already reflected in the balance. Confirmed balance returns replenish the operator's funds.

With a configured playground, the Guide and quote endpoint check finalized registration and the wallet's remaining test allowance. The server simulates the selected call and FaucetSponsor's policy before quoting. The browser verifies the target, selector, payer, and zero value before signing, and the server matches the signed envelope to the wallet's quote before relaying it.

Each warmup quote binds to the connected wallet because FaucetSponsor uses empty payer data. A fresh quote can renew a definitively refused submission within the retry cap. Canonically indexed outcomes are terminal.

## Fee attribution

Index finalized approval, onboarding, and `TestRun` events and check their transactions. An approval log in a native `0x53` envelope with the expected payer associates the callback with its receipt. Sum receipt `gasUsed × effectiveGasPrice` per block and reconcile the registry's historical balance and other recorded movements before adding exact sponsor expenditure. An account balance change in an isolated block can establish a sender-paid rejection. Mark ambiguous fees as unresolved. Store chain-derived evidence and the index cursor so the dashboard can report data freshness.

The browser confirms registration, badge, or test success on a finalized transaction with the matching action event. The test counter comes from `SponsoredPlayground`, and the receipt shows the independently verified payer and fee.

Campaign warmup attribution reconciles all verified FaucetSponsor approvals in the receipt block. WelcomeSponsor's spending totals use its own reconciled charges.
