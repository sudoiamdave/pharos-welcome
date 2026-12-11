# Pharos Welcome

Pharos Welcome lets a dApp sponsor a new user's first actions on Pharos Atlantic Testnet. The public flow uses FaucetSponsor for eligible registration and playground calls. A funded WelcomeSponsor deployment uses short-lived vouchers and reserved fee allowances for registration and welcome badges. The sponsor console shows on-chain allowances, reported failures, and reconciled PHRS spending.

**Challenge entry** · Track 1, Custom `willPay` Policy Contract. [Campaign rules](https://daffy-helicona-72b.notion.site/Build-Gasless-on-Pharos-Developer-Challenge-42be6346f1e880538bc4d1da4389ca72)

## Hosted demo

Connect an Atlantic test wallet in the Guide for public FaucetSponsor registration. An active, unregistered wallet can proceed at its current PHRS balance. A fresh wallet can request a grant while the operator has funds available, then sign a transfer to return the unused PHRS. The Guide shows the sponsor, available actions, and actual fee payer. [Pharos Welcome](https://pharos-welcome.vercel.app) · [Judge demo](https://pharos-welcome.vercel.app/demo)

When the playground is configured, registration unlocks the Guide's **Test contract** step. A wallet can complete up to three successful `runTest()` calls. The test wallet signs each call as a separate native `0x53` transaction, and the Guide shows the verified fee payer. The playground deployment and live test receipts are pending. [Playground setup](DEPLOYMENT.md#deploy-the-playground-companion) · [Local checks](TEST_REPORT.md#playground-checks)

In the earlier public registration release, a fresh wallet requested activation without an invite, returned the unused grant, and held 0 PHRS before and after its native `0x53` registration. FaucetSponsor paid 0.000082473 PHRS. [Finalized registration](https://atlantic.pharosscan.xyz/tx/0xaf29c6aa1879d3aefbc8ebf39dc32113b8a1d37896d837851bca701982a37ad2) · [Public browser evidence](evidence/atlantic-browser-public-warmup.json)

The funded WelcomeSponsor pilot and its native policy receipts are pending. [Live verification status](TEST_REPORT.md#feature-status)

## Run locally

Use Node.js 24 or later, npm, and [Foundry](https://book.getfoundry.sh/getting-started/installation).

```sh
npm ci
forge build
npm run dev
```

Set `MONGODB_URI` to the Atlas connection or a local replica set, then run `npm run db:init` to initialize the database. The test commands start their own loopback replica set. [Atlas setup](DEPLOYMENT.md#vercel-hosting)

Open [Pharos Welcome](http://localhost:3000), the [judge demo](http://localhost:3000/demo), or the [sponsor console](http://localhost:3000/admin). Set up the Atlantic contracts and copy the app configuration in [DEPLOYMENT.md](DEPLOYMENT.md) to enable live actions. Before setup, the app displays deployment status.

On the landing page, connect a wallet, scroll through the activation story, or go directly to the Guide from an action card. The desktop scene scrubs with scroll. Phones and reduced-motion displays use stills. The judge demo opens in Guide mode with the current wallet step and a receipt drawer. Explore opens a curved Atlantic gallery with keyboard controls and a static fallback.

The user can create a dedicated browser testnet wallet or connect an encrypted Ethereum JSON keystore. The wallet signs the native `0x53` transaction locally. Sponsor owners use an injected EVM wallet for ordinary policy updates on Atlantic.

WelcomeOnboarding, WelcomeSponsor, and BoundaryFixture are deployed and source-verified on Atlantic. The app and CLI use the official public Atlantic RPC. Set `DEMO_FAUCET_WARMUP=1` for public registration and test calls with the campaign FaucetSponsor. The WelcomeSponsor mode retains private invites for demo enrollment and requires a funded registry vault for its voucher policy and badge action. [Deployment manifest](deployments/atlantic.json) · [Finalized bytecode checks](evidence/atlantic-deployments.json) · [Deployment guide](DEPLOYMENT.md)

## Run the checks

The recorded A/B/C run covers a sponsored application revert, a direct policy denial, and a successful sponsored control. The fee write-up identifies both sponsors and the sender-paid fee. [Assigned-wallet results](TEST_REPORT.md#assigned-wallet-verification) · [Reproduction command](DEPLOYMENT.md#verify-the-assigned-wallet-receipts)

```sh
forge test
npm run typecheck
npm run test:coverage
npx playwright install chromium
npm run test:e2e
npm run build
```

- [Technical research](TECHNICAL_RESEARCH.md) covers the verified protocol format and public reference transactions.
- [Architecture](ARCHITECTURE.md) describes policy, wallet, API, and settlement interfaces.
- [Deployment](DEPLOYMENT.md) covers reproducible Atlantic setup, source verification, and boundary proof.
- [Judge demo](DEMO_SCRIPT.md) walks through fresh and preactivated wallets.
- [Test report](TEST_REPORT.md) records executed checks and live verification status.

Onboarding photo from [Unsplash](https://images.unsplash.com/photo-1500375592092-40eb2168fd21). [Photo license](https://unsplash.com/license)
