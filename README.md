# Pharos Welcome

Pharos Welcome lets a dApp sponsor a new user's first actions on Pharos Atlantic Testnet. The sponsor contract limits eligible targets and functions, reserves a fee allowance for each wallet, and approves exact calls using short-lived vouchers. The demo lets users register and claim a welcome badge. The sponsor console shows on-chain allowances, reported failures, and reconciled PHRS spending.

**Challenge entry** · Track 1, Custom `willPay` Policy Contract. [Campaign rules](https://daffy-helicona-72b.notion.site/Build-Gasless-on-Pharos-Developer-Challenge-42be6346f1e880538bc4d1da4389ca72)

## Hosted demo

Open the judge demo to inspect the finalized registration and its fee evidence. The Guide checks a connected wallet's eligibility against the live WelcomeSponsor policy. [Pharos Welcome](https://pharos-welcome.vercel.app) · [Judge demo](https://pharos-welcome.vercel.app/demo)

## Run locally

Use Node.js 24 or later, npm, and [Foundry](https://book.getfoundry.sh/getting-started/installation).

```sh
npm ci
forge build
npm run dev
```

Set `MONGODB_URI` to the Atlas connection or a local replica set, then run `npm run db:init` to initialize the database. The test commands start their own loopback replica set. [Atlas setup](DEPLOYMENT.md#vercel-hosting)

Open [Pharos Welcome](http://localhost:3000), the [judge demo](http://localhost:3000/demo), or the [sponsor console](http://localhost:3000/admin). Set up the Atlantic contracts and copy the app configuration in [DEPLOYMENT.md](DEPLOYMENT.md) to enable live actions. Before setup, the app displays deployment status.

The judge demo opens in Guide mode with the current wallet step and a receipt drawer. Explore opens a curved Atlantic gallery. The same walkthrough works with a static poster when WebGL or motion is disabled.

The user can create a dedicated browser testnet wallet or connect an encrypted Ethereum JSON keystore. The wallet signs the native `0x53` transaction locally. Sponsor owners use an injected EVM wallet for ordinary policy updates on Atlantic.

The three Atlantic contracts are deployed and source-verified. The app and CLI use the official public Atlantic RPC by default in the example configuration. WelcomeSponsor's own live pilot requires a funded registry vault. The campaign FaucetSponsor can sponsor a separate onboarding warmup. [Deployment manifest](deployments/atlantic.json) · [Finalized bytecode checks](evidence/atlantic-deployments.json) · [Deployment guide](DEPLOYMENT.md)

An active wallet registered on the deployed onboarding contract with 0 PHRS before and after. The native `0x53` receipt and the exact vault debit show that FaucetSponsor covered 0.000082473 PHRS. [Confirmed registration](https://atlantic.pharosscan.xyz/tx/0x67ce606277f2dfd9aa7e078cab08d529fe34ed8a8f120f791e4f66b7dae3ba5c) · [Fee evidence](evidence/atlantic-faucet-registration.json)

## Run the checks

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
