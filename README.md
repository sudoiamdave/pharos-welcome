# Pharos Welcome

Pharos Welcome lets a dApp sponsor a new user's first actions on Pharos Atlantic Testnet. The sponsor contract limits eligible targets and functions, reserves a fee allowance for each wallet, and approves exact calls using short-lived vouchers. The demo lets users register and claim a welcome badge. The sponsor console shows on-chain allowances, reported failures, and reconciled PHRS spending.

**Challenge entry** · Track 1, Custom `willPay` Policy Contract. [Campaign rules](https://daffy-helicona-72b.notion.site/Build-Gasless-on-Pharos-Developer-Challenge-42be6346f1e880538bc4d1da4389ca72)

## Hosted demo

Open the judge demo to check a test wallet, enter a demo invite and inspect a finalized registration. The Guide displays the active sponsor, available actions and actual fee payer. [Pharos Welcome](https://pharos-welcome.vercel.app) · [Judge demo](https://pharos-welcome.vercel.app/demo)

A fresh wallet received an activation grant in the hosted Guide, returned its balance, and submitted a native `0x53` registration with 0 PHRS before and after. FaucetSponsor paid 0.000082473 PHRS, and the Guide showed **0 of 1 registrations** remaining. [Finalized registration](https://atlantic.pharosscan.xyz/tx/0xa342367d6173948ce65eb9713fe8184dfdee2e1251f8bf0ff4b975b57509c0bb) · [Hosted browser evidence](evidence/atlantic-browser-warmup.json)

The WelcomeSponsor pilot, Track 1 custom policy boundary receipts, and A/B/C quota checks are pending. [Live verification status](TEST_REPORT.md#feature-status)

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

The three Atlantic contracts are deployed and source-verified. The app and CLI use the official public Atlantic RPC. Set the opt-in setting described in the deployment guide to let an invited wallet complete one registration with the campaign FaucetSponsor. WelcomeSponsor's voucher policy and badge action require its own funded registry vault. [Deployment manifest](deployments/atlantic.json) · [Finalized bytecode checks](evidence/atlantic-deployments.json) · [Deployment guide](DEPLOYMENT.md)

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
