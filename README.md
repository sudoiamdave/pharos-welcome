# Pharos Welcome

**Gasless onboarding for Pharos Atlantic Testnet.** Pharos Welcome is a reusable `willPay` sponsor, onboarding contract, browser Guide, sponsor console, SDK, and verification CLI. A new wallet can register and make its first sponsored calls without holding PHRS, while every fee is attributed from finalized receipts rather than inferred from a shared vault balance.

[Live demo](https://pharos-welcome.vercel.app/demo) · [Sponsor console](https://pharos-welcome.vercel.app/admin) · [Architecture](ARCHITECTURE.md) · [Deployment guide](DEPLOYMENT.md) · [Test report](TEST_REPORT.md)

Built for **Build Gasless on Pharos — Track 1, Custom `willPay` Policy Contract**. [Campaign rules](https://daffy-helicona-72b.notion.site/Build-Gasless-on-Pharos-Developer-Challenge-42be6346f1e880538bc4d1da4389ca72)

> **Wallet signing note:** Most browser wallets, including Rabby and current MetaMask, no longer support the raw `eth_sign` call that Pharos native `0x53` requires. Use **Other wallet options → Import account key** to keep the same Atlantic address; the key stays local and an encrypted backup is downloaded. The live demo also shows this as a dismissible notice.

## Why this exists

New users usually need gas before they can try a dApp. Pharos native `0x53` sponsorship flips that: the application asks a payer policy whether it will cover the fee, and the payer can sponsor the exact call. The hard part is not the happy path. It is making sponsorship safe enough to reuse:

- the caller cannot spend another wallet's quota;
- changing the target, selector, value, gas limit, or fee cap is rejected;
- vouchers are bound to the exact calldata and nonce;
- an approved application revert still consumes the authorized exposure and charges the sponsor;
- quota and fee attribution are reconciled from receipts and settlement records, not from a vault delta alone.

This repository implements that policy, a reference onboarding flow, and a read-only verifier that another developer can point at the recorded Atlantic receipts.

## What is reusable

| Component | What it gives another team |
| --- | --- |
| `contracts/WelcomeSponsor.sol` | A custom `willPay(PaymentContext)` sponsor with per-wallet quota, global/demo budget partitions, target-and-selector rules, gas/fee caps, nonce replay protection, and issuer-signed vouchers. |
| `contracts/WelcomeOnboarding.sol` | A minimal one-time registration and welcome-badge contract that works for sponsored and ordinary calls. |
| `contracts/BoundaryFixture.sol` | A deterministic application-revert target used to prove fee and quota behavior. |
| `src/lib/native.ts`, `src/lib/voucher.ts`, `src/lib/browser-transaction.ts` | Native `0x53` field encoding, digest signing, sender recovery, voucher binding, and exact EIP-1559 activation transfers. |
| `src/server/` | Quote preparation, exact-envelope validation, session auth, durable broadcast outbox, idempotent submission, indexer, and fee attribution. |
| `src/components/` | A complete Guide, wallet options, receipt drawer, activity view, and sponsor console. |
| `scripts/deploy-atlantic.ts`, `scripts/verify-atlantic.ts`, `scripts/check-deployments.ts` | Reproducible deployment, source/bytecode verification, and read-only on-chain evidence checks. |

The app is a reference integration. The sponsor contract, native signing helpers, and verifier can be reused by a different dApp without adopting the Guide.

## How it works

```text
Browser wallet / local signer
        │  personal_sign session proof
        ▼
Next.js Guide + API
        │  quote: exact target, selector, value, gas, fees, payer, payerData
        │  browser signs the raw native digest and returns signed bytes
        ▼
Pharos Atlantic node ──► payer.willPay(PaymentContext)
        │                         │
        │                         ├─ FaucetSponsor (public warmup)
        │                         └─ WelcomeSponsor (reserved quota + issuer voucher)
        ▼
WelcomeOnboarding / SponsoredPlayground / BoundaryFixture
        │
        ▼
Finalized receipt ──► indexer ──► payer attribution + quota reconciliation
```

Policy invariants enforced by the sponsor:

- `msg.sender` must be the configured native caller, or the sender when the caller is unset;
- exactly one zero-value call is allowed;
- the target must have code and the selector must be enabled;
- the gas limit and both fee fields must be inside the rule cap;
- the authorization nonce cannot be reused;
- the payer data must contain a valid issuer signature over the sender, nonce, target, value, calldata hash, gas, fees, and expiry;
- approval debits the quota and maximum signed exposure before the application call runs.

## Submission checklist

| Requirement | Where to find it |
| --- | --- |
| Reusable source code | `contracts/`, `src/`, `scripts/`, and the tests below. |
| README with purpose and usage | This file, plus [ARCHITECTURE.md](ARCHITECTURE.md) and [DEPLOYMENT.md](DEPLOYMENT.md). |
| Verification scripts and exact commands | `npm run verify:boundaries` and the commands in [Boundary verification](#boundary-verification). |
| Initial account and quota snapshots | [Snapshot table](#initial-and-final-snapshots) and [evidence/atlantic-assigned-comparison.json](evidence/atlantic-assigned-comparison.json). |
| Confirmed Atlantic receipts, including Account B | [Receipt table](#confirmed-atlantic-receipts). |
| Fee-attribution write-up | [Fee attribution](#fee-attribution). |

## Hosted demo

Open the [Judge demo](https://pharos-welcome.vercel.app/demo) and select **Start onboarding**.

- **Create test wallet** generates a local Atlantic wallet and downloads a password-encrypted backup.
- **Use saved test wallet** unlocks an existing encrypted keyfile.
- **Import account key** keeps an extension address by pasting its Atlantic testnet private key locally and downloading an encrypted backup.
- **Connect browser wallet** signs the session challenge with `personal_sign` and the native digest with raw `eth_sign`.

Rabby and current MetaMask reject raw `eth_sign`, so an extension-only path cannot sign the Pharos digest every time. For those wallets, use **Other wallet options → Import account key** with the same testnet key. The address is preserved, the key stays in the browser tab, and the backup is encrypted locally before download. The app never sends the key to the server.

The public Guide uses FaucetSponsor for eligible registration and up to three successful playground calls. A fresh wallet requests a 0.001 PHRS activation grant, returns the unused grant, and registers at 0 PHRS. The return transfer is computed from the grant and the actual fee, so a wallet that already held PHRS keeps its pre-existing balance. [Public registration receipt](https://atlantic.pharosscan.xyz/tx/0xaf29c6aa1879d3aefbc8ebf39dc32113b8a1d37896d837851bca701982a37ad2) · [Browser evidence](evidence/atlantic-browser-public-warmup.json)

## Boundary verification

### One command

```sh
npm run verify:boundaries
```

This command runs four Foundry boundary tests and then the read-only on-chain verifier for the recorded Account A, Account C, and Account B receipts. It needs no private keys and writes its evidence to a temporary directory. The final lines should read:

```text
4 tests passed, 0 failed, 0 skipped
Verified assigned-wallet boundary receipts and FaucetSponsor control
```

The underlying verifier command is:

```sh
ATLANTIC_EVIDENCE_DIR="$(mktemp -d)" npm run verify:atlantic -- --assigned-proof \
  0xd64ec54578c5926a9861a576bbe98039027880a188d52b4977db1d0f57c2b1dc \
  0x020bba2b53fb1f2b9cada553e6869f929ecb02858516983b08a0089884eebaa0 \
  0xe3d90f526883d2f3cbc8c7281086a184056ec14bafec072d754485a0d6e368c4
```

Pass your own hashes in the same order (`A revert`, `C direct denial`, `B control`) to verify a new run. The verifier uses the public Atlantic RPC and checks finalized receipts, payer approvals, sender balances, registry debits, and quota snapshots at the recorded blocks.

### What the cases prove

| Brief | Case | Evidence |
| --- | --- | --- |
| A. Identity and call isolation | `testDeniesInvalidRequestsWithoutChargingOtherWallets` tries caller/sender mismatch, an unallocated sender, missing voucher, wrong target, wrong selector, nonzero value, gas cap, fee cap, short selector, zero calls, and wrong chain. Every request is denied, and A/B quotas are unchanged. | `test/WelcomeSponsor.t.sol` |
| A. On-chain complement | Account C calls WelcomeSponsor with its own address and zero quota. The historical `willPay` simulation returns `false`, the ordinary transaction finalizes, and no approval log is emitted. C pays its own fee. | C receipt below |
| B. Application revert | Account A calls `BoundaryFixture.record(0)`. The native `0x53` application call finalizes with `status: 0x0`, while the FaucetSponsor approval remains in the receipt and the sponsor pays the fee. | A receipt below |
| B. Quota accounting | `testApprovedApplicationRevertKeepsAuthorizationDebit` proves an approved revert keeps the quota debit. The recorded A/B WelcomeSponsor quotas are identical before and after the comparison, so B's reserved capacity is intact. | Foundry test + snapshot |
| B. Control | Account B calls `BoundaryFixture.record(1)`. The native `0x53` call finalizes with `status: 0x1`, emits `Recorded(B, 1)`, and FaucetSponsor pays the fee. | B receipt below |
| C. Optional concurrency | `testFinalWalletSlotAcceptsOnlyOneOrderedRequestAndBRemainsAvailable` lets two requests pass independent preflight, then proves only the first canonical authorization consumes the final wallet slot. The second is rejected and B's capacity remains available. | `test/WelcomeSponsor.t.sol` |

The optional concurrency proof is contract-level; the recorded on-chain run does not claim a separate live micro-pool deployment. The isolated wallet slot, ordered authorization, and B control are all tested on the EVM.

### Confirmed Atlantic receipts

- **Account A application revert:** `0xd64ec54578c5926a9861a576bbe98039027880a188d52b4977db1d0f57c2b1dc` — [Atlantic Explorer](https://atlantic.pharosscan.xyz/tx/0xd64ec54578c5926a9861a576bbe98039027880a188d52b4977db1d0f57c2b1dc). Status `0x0`; native type `0x53`; FaucetSponsor approval present; `0.000059194 PHRS` paid by FaucetSponsor.
- **Account C direct policy denial:** `0x020bba2b53fb1f2b9cada553e6869f929ecb02858516983b08a0089884eebaa0` — [Atlantic Explorer](https://atlantic.pharosscan.xyz/tx/0x020bba2b53fb1f2b9cada553e6869f929ecb02858516983b08a0089884eebaa0). Status `0x1`; ordinary type `0x2`; no approval log; `0.000029932 PHRS` paid by Account C.
- **Account B sponsored control:** `0xe3d90f526883d2f3cbc8c7281086a184056ec14bafec072d754485a0d6e368c4` — [Atlantic Explorer](https://atlantic.pharosscan.xyz/tx/0xe3d90f526883d2f3cbc8c7281086a184056ec14bafec072d754485a0d6e368c4). Status `0x1`; native type `0x53`; `Recorded` identifies B with value `1`; `0.000060604 PHRS` paid by FaucetSponsor.

| Case | Status | Sender balance change | Payer | Exact fee |
| --- | --- | --- | --- | --- |
| A application revert | `0x0` | `0` | FaucetSponsor | `0.000059194 PHRS` |
| C direct denial | `0x1` | `-0.000029932 PHRS` | Account C | `0.000029932 PHRS` |
| B control | `0x1` | `0` | FaucetSponsor | `0.000060604 PHRS` |

### Initial and final snapshots

The A/B/C accounts are the assigned comparison wallets. All three started with `0.019979 PHRS`. The quota columns are the WelcomeSponsor reservation (`limit / used / reserved`) at the recorded comparison blocks.

| Account | Address | Balance before | Quota before | Balance after | Quota after |
| --- | --- | --- | --- | --- | --- |
| A | `0x22d6f8bc3fd4e4fe76778398d56754b25434829e` | `0.019979 PHRS` | `1 / 0 / 0.00022 PHRS` | `0.019979 PHRS` | `1 / 0 / 0.00022 PHRS` |
| B | `0x055552a3cd1938c47a3a103d77e347127b978af2` | `0.019979 PHRS` | `1 / 0 / 0.00022 PHRS` | `0.019979 PHRS` | `1 / 0 / 0.00022 PHRS` |
| C | `0xfbb841babab65878f8e786c2b03814cdc0246ca8` | `0.019979 PHRS` | `0 / 0 / 0` | `0.019949068 PHRS` | `0 / 0 / 0` |

The full snapshots, approvals, registry debits, balances, and receipt records are in [evidence/atlantic-assigned-comparison.json](evidence/atlantic-assigned-comparison.json).

### Fee attribution

Fee attribution uses three independent checks:

1. **Sender balance:** A and B end at exactly the same balance they started with (`0.019979 PHRS`), so neither sender paid. C's balance falls by `0.000029932 PHRS`, exactly its receipt fee, so C paid.
2. **Receipt arithmetic:** `gasUsed × effectiveGasPrice` matches the reported fee at 1 gwei for every case: `59,194 × 1 gwei = 0.000059194`, `29,932 × 1 gwei = 0.000029932`, and `60,604 × 1 gwei = 0.000060604`.
3. **Settlement records:** The FaucetSponsor registry debit is exactly `0.000059194 PHRS` for A's revert and `0.000060604 PHRS` for B's control. The WelcomeSponsor vault stays at `0.001 PHRS` for C's denial with zero debit, and no approval event is emitted.

The distinction matters: A's application reverted, but the sponsorship authorization and fee did not. B's successful control shows the same payer mechanism still leaves B's reserved quota usable. C's ordinary call shows a denied policy request does not create an approval or a sponsor debit; C pays its own gas.

## Run locally

Prerequisites: Node.js 24 or later, npm, and [Foundry](https://book.getfoundry.sh/getting-started/installation).

```sh
npm ci
forge build
cp .env.example .env.local
npm run db:init
npm run dev
```

Set `MONGODB_URI` to the Atlas connection or a local MongoDB replica set before `db:init`. The test commands start their own loopback replica set, so they do not need Atlas. For live Atlantic actions, copy the deployment values from [DEPLOYMENT.md](DEPLOYMENT.md#run-the-production-app) into `.env.local`. Before configuration, the app renders deployment status and keeps write actions unavailable.

Open:

- [http://localhost:3000](http://localhost:3000) — landing page and onboarding entry;
- [http://localhost:3000/demo](http://localhost:3000/demo) — judge Guide and Explore gallery;
- [http://localhost:3000/admin](http://localhost:3000/admin) — owner-only sponsor console.

## Run the checks

Run these sequentially. The browser and database suites each start their own backing services.

```sh
forge test
npm run typecheck
npm test -- --no-file-parallelism
npm run test:coverage
npx playwright install chromium
npm run test:e2e
npm run verify:contracts
npm run verify:boundaries
npm run build
```

The Foundry suite covers caller/action isolation, voucher binding, exact exposure debits, expired vouchers, wallet and global caps, approved application reverts, and the final-slot concurrency ordering. The Vitest suite uses a loopback MongoDB replica set and RPC fixtures for quote validation, activation, concurrent reservations, indexer recovery, receipt settlement, and browser-signed activation sweeps. Serial Vitest files keep the loopback MongoDB fixture within its connection budget; the default parallel run can time out on a small machine. Chromium covers the Guide, wallet options, extension signing, pending and confirmed receipts, disconnection, network switching, the mobile layout, and the Explore fallback.

## Deployed contracts

| Contract | Atlantic address | Role |
| --- | --- | --- |
| WelcomeSponsor | [`0x45fc05647810e97054a80b0d1f878d644b4ace08`](https://atlantic.pharosscan.xyz/address/0x45fc05647810e97054a80b0d1f878d644b4ace08) | Custom `willPay` policy, quota, vouchers, budgets. |
| WelcomeOnboarding | [`0xcd898ad71787c932c1ebe00ed1d20de3eeae7aca`](https://atlantic.pharosscan.xyz/address/0xcd898ad71787c932c1ebe00ed1d20de3eeae7aca) | One-time registration and welcome badge. |
| BoundaryFixture | [`0xe82128e45d0550aa7bf78f61f0a5a9c8ad73b3e6`](https://atlantic.pharosscan.xyz/address/0xe82128e45d0550aa7bf78f61f0a5a9c8ad73b3e6) | Deterministic revert/control target. |
| SponsoredPlayground | [`0x75eee9a3cee423cf2e92435c27e2cb5d89a3dcad`](https://atlantic.pharosscan.xyz/address/0x75eee9a3cee423cf2e92435c27e2cb5d89a3dcad) | Three-call sponsored test surface. |
| Campaign FaucetSponsor | [`0x0873e89858d3b08da1b7bd63a8846a12ffdb1356`](https://atlantic.pharosscan.xyz/address/0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356) | Public warmup payer. |

The deployment manifest, constructor arguments, and creation hashes are in [deployments/atlantic.json](deployments/atlantic.json). Source and bytecode checks are recorded in [evidence/atlantic-deployments.json](evidence/atlantic-deployments.json).

## Repository layout

```text
contracts/              willPay sponsor, onboarding, playground, boundary fixture
src/components/         Guide, wallet dialog, receipts, admin console
src/lib/                native envelope, voucher, browser signing, contracts, model
src/server/             API routes, quote validation, outbox, indexer, settlement
scripts/                deployment, bytecode verification, on-chain evidence
test/                   Foundry policy and application tests
tests/                  Vitest API, indexer, native, and CLI tests
e2e/                    Playwright browser flows
evidence/               Recorded Atlantic receipts and quota snapshots
deployments/            Published contract manifest
```

## Wallet and security notes

- Local wallets and imported account keys are held in browser memory. The downloaded backup is encrypted with the user's password; the private key is never posted to the server.
- Browser extensions are asked for the raw Pharos digest via `eth_sign`. A prefixed message signature is rejected before broadcast.
- The server validates the exact signed envelope against the quote, including sender, chain, nonce, target, value, calldata, gas, fees, payer, and payer data.
- Session challenges are one-time and origin-checked. Broadcast submission is idempotent and keyed by the signed hash.
- Operator and issuer keys live only in the server environment. Owner policy writes are signed by the owner wallet.
- The audit findings and remediation status are recorded in [TEST_REPORT.md](TEST_REPORT.md).

## More documentation

- [Architecture](ARCHITECTURE.md) — sponsor interface, API routes, persistence, and fee attribution design.
- [Deployment](DEPLOYMENT.md) — Atlantic deployment, source verification, Vercel hosting, and assigned-wallet reproduction.
- [Test report](TEST_REPORT.md) — executed checks, audit findings, boundary criteria, and hosted verification.
- [Judge demo script](DEMO_SCRIPT.md) — walkthrough for fresh and preactivated wallets.
- [Technical research](TECHNICAL_RESEARCH.md) — native `0x53` wire format and public reference transactions.

## Acknowledgements

Built with [Next.js](https://nextjs.org), [viem](https://viem.sh), [Foundry](https://book.getfoundry.sh), and [OpenZeppelin Contracts](https://www.openzeppelin.com/contracts). Onboarding photo from [Unsplash](https://images.unsplash.com/photo-1500375592092-40eb2168fd21); see the [Unsplash license](https://unsplash.com/license).
