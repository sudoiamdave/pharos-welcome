# Pharos Welcome

Pharos Welcome lets a dApp sponsor a new user's first actions on Pharos Atlantic Testnet. The public flow uses FaucetSponsor for eligible registration and playground calls. A funded WelcomeSponsor deployment uses short-lived vouchers and reserved fee allowances for registration and welcome badges. The sponsor console shows on-chain allowances, reported failures, and reconciled PHRS spending.

**Challenge entry** · Track 1, Custom `willPay` Policy Contract. [Campaign rules](https://daffy-helicona-72b.notion.site/Build-Gasless-on-Pharos-Developer-Challenge-42be6346f1e880538bc4d1da4389ca72)

## Hosted demo

Use **Start onboarding** to create and connect a fresh Atlantic test wallet in the browser. Follow the Guide to activate it, sign its on-chain registration, and run a sponsored test. A fresh wallet can request a grant while operator funds are available, then sign a transfer to return the unused PHRS. The sweep returns exactly the activation grant; any PHRS the wallet already held is preserved, so an earlier faucet claim cannot block activation. Active wallets can go directly to registration. [Pharos Welcome](https://pharos-welcome.vercel.app) · [Judge demo](https://pharos-welcome.vercel.app/demo)

Confirmed registration unlocks **Run a test**. A wallet can complete up to three successful `runTest()` calls and inspect the fee payer in each receipt. Two direct native `0x53` calls verified that FaucetSponsor paid the fees while the registered wallet held 0 PHRS. [Live Guide](https://pharos-welcome.vercel.app/demo#guide-current) · [Atlantic evidence](evidence/atlantic-playground.json)

In the earlier public registration release, a fresh wallet requested activation without an invite, returned the unused grant, and held 0 PHRS before and after its native `0x53` registration. FaucetSponsor paid 0.000082473 PHRS. [Finalized registration](https://atlantic.pharosscan.xyz/tx/0xaf29c6aa1879d3aefbc8ebf39dc32113b8a1d37896d837851bca701982a37ad2) · [Public browser evidence](evidence/atlantic-browser-public-warmup.json)

The custom WelcomeSponsor vault remains below the live registry's water level, so its native sponsored pilot is recorded as `TX_SPONSOR_BELOW_WATER_LEVEL` rather than presented as a success. The required boundary proof uses the assigned A/B/C accounts and the campaign FaucetSponsor; Account C separately demonstrates the custom policy's zero-quota denial. [Live verification status](TEST_REPORT.md#feature-status)

## Submission evidence

- **Reusable source:** `contracts/` contains the custom `willPay` sponsor, onboarding, and boundary fixture; `src/` and `scripts/` contain the app, SDK, deployment, and verification tooling.
- **Reproduction:** [DEPLOYMENT.md](DEPLOYMENT.md#verify-the-assigned-wallet-receipts) lists the exact `--assigned-proof` command and all three receipt hashes. The verifier reads finalized state only from the public Atlantic RPC.
- **Initial snapshot:** A and B each had one reserved WelcomeSponsor attempt (`0.00022 PHRS`, zero used); C had zero. All three accounts started at `0.019979 PHRS`.
- **Final snapshot:** A and B still had the same unused attempt; C still had zero. [Quota and settlement evidence](evidence/atlantic-assigned-comparison.json)

| Case | Confirmed receipt | Result | Fee attribution |
| --- | --- | --- | --- |
| A application revert | [`0xd64e…b1dc`](https://atlantic.pharosscan.xyz/tx/0xd64ec54578c5926a9861a576bbe98039027880a188d52b4977db1d0f57c2b1dc) | `status: 0x0`; approval remained but the fixture reverted | FaucetSponsor paid `0.000059194 PHRS`; A stayed at `0.019979 PHRS` |
| C direct policy denial | [`0x020b…eaa0`](https://atlantic.pharosscan.xyz/tx/0x020bba2b53fb1f2b9cada553e6869f929ecb02858516983b08a0089884eebaa0) | `willPay` returned false; no approval or registry debit | C self-paid `0.000029932 PHRS`; WelcomeSponsor vault stayed at `0.001 PHRS` |
| B sponsored control | [`0xe3d9…68c4`](https://atlantic.pharosscan.xyz/tx/0xe3d90f526883d2f3cbc8c7281086a184056ec14bafec072d754485a0d6e368c4) | Native `0x53`, `status: 0x1`; `Recorded` identified B | FaucetSponsor paid `0.000060604 PHRS`; B stayed at `0.019979 PHRS` |

## Run locally

Use Node.js 24 or later, npm, and [Foundry](https://book.getfoundry.sh/getting-started/installation).

```sh
npm ci
forge build
npm run dev
```

Set `MONGODB_URI` to the Atlas connection or a local replica set, then run `npm run db:init` to initialize the database. The test commands start their own loopback replica set. [Atlas setup](DEPLOYMENT.md#vercel-hosting)

Open [Pharos Welcome](http://localhost:3000), the [judge demo](http://localhost:3000/demo), or the [sponsor console](http://localhost:3000/admin). Set up the Atlantic contracts and copy the app configuration in [DEPLOYMENT.md](DEPLOYMENT.md) to enable live actions. Before setup, the app displays deployment status.

The desktop landing scene scrubs with scroll. Phones and reduced-motion displays use stills. The judge demo opens the Guide at the wallet’s current step. Wallet details, activity, and a verified example expand on demand. Explore opens a curved Atlantic gallery with keyboard controls and a static fallback.

The Guide creates a dedicated testnet wallet in the browser and downloads a password-encrypted backup. A visitor can reopen their own backup under **Other wallet options**. The local wallet signs native `0x53` transactions. A connected extension can also join sponsorship directly: it signs the session challenge with `personal_sign` and the native transaction digest with `eth_sign`. Before broadcasting, the app recovers the sender from the digest signature and rejects any wallet that returns a prefixed message signature instead of the raw Pharos digest. A wallet that cannot raw-sign gets a precise capability error and can open **Other wallet options** to use an encrypted keyfile for the same address. Sponsor owners use an injected EVM wallet for ordinary policy updates on Atlantic.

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
