# Atlantic deployment

Use Atlantic testnet wallets under your control. The CLI defaults to the official public Atlantic RPC. Run verification sequentially within its 500 requests per five minutes and 64 pending transactions per address. The campaign asks for a dedicated endpoint for independent verification. At a 1 gwei fee cap, 20 PHRS remains the working estimate for WelcomeSponsor's registry deposit floor. Confirm the floor with a successful custom-sponsor pilot. [Atlantic network](https://docs.pharos.xyz/getting-started/network/atlantic-testnet) · [Campaign brief](https://daffy-helicona-72b.notion.site/Build-Gasless-on-Pharos-Developer-Challenge-42be6346f1e880538bc4d1da4389ca72)

## Confirmed Atlantic deployment

| Contract | Address | Finalized deployment |
| --- | --- | --- |
| WelcomeSponsor | [`0x45fc05647810e97054a80b0d1f878d644b4ace08`](https://atlantic.pharosscan.xyz/address/0x45fc05647810e97054a80b0d1f878d644b4ace08) | [Block 34190545](https://atlantic.pharosscan.xyz/tx/0xacf232bffab9c72d8a2cd687663ed178f94f341a4e0d571db3bfb09394044e05) |
| WelcomeOnboarding | [`0xcd898ad71787c932c1ebe00ed1d20de3eeae7aca`](https://atlantic.pharosscan.xyz/address/0xcd898ad71787c932c1ebe00ed1d20de3eeae7aca) | [Block 34190528](https://atlantic.pharosscan.xyz/tx/0x5bbb6a98e029bae26a305f2a58412f5f6526cf737a53c135225c9a8cf36371b0) |
| BoundaryFixture | [`0xe82128e45d0550aa7bf78f61f0a5a9c8ad73b3e6`](https://atlantic.pharosscan.xyz/address/0xe82128e45d0550aa7bf78f61f0a5a9c8ad73b3e6) | [Block 34190537](https://atlantic.pharosscan.xyz/tx/0xb9c6c7a76704b904f56c26f9cccf16f056634485d7cb619ae98a857d4e1c9082) |
| SponsoredPlayground | [`0x75eee9a3cee423cf2e92435c27e2cb5d89a3dcad`](https://atlantic.pharosscan.xyz/address/0x75eee9a3cee423cf2e92435c27e2cb5d89a3dcad) | [Block 34506529](https://atlantic.pharosscan.xyz/tx/0xb6123c97e5b6afaa91e61443a9b4918e17d22d72627b936ef7d992e11a1cbd69) |

The deployments finalized in ordinary transactions using the official public RPC. `forge build && npm run verify:contracts` matched all four deployments to the source build. PharosScan published source for WelcomeSponsor, WelcomeOnboarding, and BoundaryFixture. The earlier SponsoredPlayground source submission returned HTTP 403; the current audit-hardened deployment at the address above is bytecode-verified against this build. [Receipt and bytecode evidence](evidence/atlantic-deployments.json) · [SocialScan verification API](https://thehemera.gitbook.io/explorer-api/verify-smart-contract/verify-smart-contract/verify-with-socialscan-api)

## Confirmed sponsor configuration

The owner enabled the registration, welcome badge, and boundary fixture selectors. Each rule allows up to 220,000 gas at a fee cap of 1 gwei. The separate registry fee cap is also 1 gwei. All four transactions finalized. The setup used 0.000217932 PHRS, leaving 0.007279636 PHRS in the deployer wallet. The registry reported 0 PHRS locked after setup. [Registration rule](https://atlantic.pharosscan.xyz/tx/0x8d725068e49a8737d9911bd20ee716be02e854ce5aa428cf3524c2a26e680a9d) · [Badge rule](https://atlantic.pharosscan.xyz/tx/0x5763602321615a59dd311144c46027691c35ebbee5aa1cfad9ec5f97bd23d154) · [Fixture rule](https://atlantic.pharosscan.xyz/tx/0xdd3a452d0ffde79f56b4a587785ba66ab8ff08132f42255a429b1a681b9367a5) · [Registry cap](https://atlantic.pharosscan.xyz/tx/0x60410e410153ff184a1d58bebf1712d170533bed349faf1ba5f340299c0a34e5)

## Configure the CLI

Keep a private environment file outside the repository with restrictive permissions. Use separate Atlantic testnet keys for the owner, voucher issuer, demo operator, and A/B/C verification wallets. The demo operator needs ordinary PHRS for grants and enrollment. The issuer signs off-chain. Use a separate warmup wallet so pilot wallet A stays fresh.

| Variable | Use |
| --- | --- |
| `ATLANTIC_RPC_URL` | HTTPS Atlantic endpoint for native transaction fields, finalized reads, archive balances, and `eth_getProof.isExist`. The CLI defaults to `https://atlantic.dplabs-internal.com`. |
| `ATLANTIC_OPERATOR_KEY` | Owner/deployer testnet key. |
| `VOUCHER_ISSUER_PRIVATE_KEY` | Off-chain voucher issuer testnet key. |
| `DEMO_OPERATOR_PRIVATE_KEY` | Activation grant funder and on-chain demo enroller. |
| `ATLANTIC_VAULT_FUND_PHRS` | Decimal PHRS to lock. Confirm the floor on the pilot. |
| `ATLANTIC_FEE_CAP_WEI` | Registry and initial rule fee cap. Defaults to 1 gwei. |
| `ATLANTIC_NATIVE_CALLER` | Optional verified protocol callback caller. Defaults to the draft's sender binding. |
| `ATLANTIC_A_KEY`, `ATLANTIC_B_KEY`, `ATLANTIC_C_KEY` | Controlled role keys for incremental live proof. B must be unregistered and sponsorship-ready with zero native balance at the control call. |
| `ATLANTIC_WARMUP_KEY` | Fresh, controlled testnet signer for `--faucet-register`. |
| `ATLANTIC_DEPLOYMENT_JSON`, `ATLANTIC_EVIDENCE_DIR` | Override the default deployment manifest and evidence directory. |
| `ATLANTIC_ARTIFACTS_DIR` | Override the default Foundry `out` directory for deploying or verifying bytecode. |

```sh
npm ci
forge build
node --env-file=/absolute/private/atlantic.env --import tsx scripts/deploy-atlantic.ts
node --env-file=/absolute/private/atlantic.env --import tsx scripts/verify-atlantic.ts --pilot
node --env-file=/absolute/private/atlantic.env --import tsx scripts/verify-atlantic.ts
```

Use `npm run deploy:atlantic -- --contracts-only` to create the three contracts and save the manifest before vault funding. Use `npm run deploy:atlantic -- --configure-only` to finalize the allowlist and registry fee cap. Resume with the default deploy command to fund the vault.

The deployment CLI writes each signed transaction to a private `*-tx.lock` journal beside the manifest before broadcasting it. After a provider or finality error, rerun the same command with the same settings and retain the journal. The CLI reconciles the saved hash and reuses the exact signed bytes if the RPC has yet to observe the transaction. A finalized revert goes into `failedTransactions` and can be retried after correcting its cause. A recorded vault lock has to match the requested PHRS amount.

The equivalent npm entry points are `npm run deploy:atlantic`, `npm run verify:atlantic -- --pilot`, and `npm run verify:atlantic` with the environment already loaded. For the campaign warmup use `npm run verify:atlantic -- --warmup` with your activated warmup key set as `ATLANTIC_A_KEY`. Run each verification mode once against its starting state. If a verification command encounters a provider error, check its output file for the recorded submission hashes and reconcile their receipts before retrying the proof.

Review `deployments/atlantic.json` and the pilot and boundary JSON files under `evidence/`. Require recorded confirmation, exact fee reconciliation, and a successful B control before treating the demonstration as live. Preserve those public artifacts alongside the fee write-up in the submission. Compare historical registry balances around the receipt block when reproducing fee evidence.

## Deploy the playground companion

Use the existing manifest and set `ATLANTIC_OPERATOR_KEY` to its deployment owner, funded with PHRS for contract creation.

```sh
forge build
npm run deploy:atlantic -- --playground
npm run verify:contracts
```

Use `npm run deploy:atlantic -- --playground --force` after a `SponsoredPlayground` source change. The force path ignores the saved deployment hash and any pending journal for that step, signs a new creation transaction, and records the new address and hash in the manifest. Reusing the default command remains safe when the source is unchanged.

The deploy command binds `SponsoredPlayground` to the manifest's `WelcomeOnboarding`, waits for finality, and records `playground` and `transactions.playgroundDeploy` in the manifest. The verifier compares the finalized creation input, including the onboarding constructor argument, and runtime bytecode against the Foundry build. It masks compiler-declared immutable positions in the runtime comparison. [Deployment manifest](deployments/atlantic.json)

New playground deployments require an onboarding address with deployed code. The current manifest references the constructor-checked deployment at `0x75eee9a3cee423cf2e92435c27e2cb5d89a3dcad`. The earlier `0xc711802d785cce0a0b8a5185a02579c5f2af2a67` deployment and its receipts remain historical evidence.

The command below reproduces fee attribution and the `0 → 1 → 2` on-chain counter increments for the recorded zero-PHRS wallet. Substitute your own registration and first two test hashes when reproducing with a new wallet.

```sh
ATLANTIC_EVIDENCE_DIR="$(mktemp -d)" npm run verify:atlantic -- --playground-proof \
  0xaf29c6aa1879d3aefbc8ebf39dc32113b8a1d37896d837851bca701982a37ad2 \
  0x268ef800b014531c5b9695b2a5c9950698888b84073eb4021126f29e23e03f9d \
  0x67fa895a749bafdc5561264e99b1399395cd9b79be5b191ed589bb484bfc48b5
```

## FaucetSponsor onboarding warmup

Use `npm run verify:atlantic -- --faucet-register` with the deployment owner key and `ATLANTIC_WARMUP_KEY`. Use a new evidence directory for a reproduction. The command checks the campaign FaucetSponsor's policy, sends a 0.001 PHRS activation grant, and sweeps the leftover balance back to the funder. It then sends the exact registration call from the active zero-PHRS wallet and records the finalized receipt, sender balances, application event, and isolated registry debit. At 1 gwei, budget 0.001021 PHRS for the grant and its first transfer. The grant and sweep fees total 0.000042 PHRS when both use 21,000 gas at that rate.

This is a campaign FaucetSponsor warmup for the onboarding contract. The Track 1 boundary cases and Account B control are collected using the organizer's assigned accounts or the funded project sponsor. If a warmup command stops partway through, inspect the saved hashes and chain state before retrying. [Campaign brief](https://daffy-helicona-72b.notion.site/Build-Gasless-on-Pharos-Developer-Challenge-42be6346f1e880538bc4d1da4389ca72)

The confirmed run returned 0.000979 PHRS of the grant. The activation and sweep together cost 0.000042 PHRS. At finalized block 34,220,450 the sender stayed at 0 PHRS, `Registered` identified the original sender, and the 82,473 gas used at 1 gwei matched FaucetSponsor's 0.000082473 PHRS registry debit. [Activation grant](https://atlantic.pharosscan.xyz/tx/0xdac3933b1e30443d620ac33eda2aa675c4e5ee8d029021badd1f13d8c024b48e) · [Balance sweep](https://atlantic.pharosscan.xyz/tx/0xcaf3816449adf42c7301e2d267142d303fe574879e54bd067f50feae16a2591f) · [Registration](https://atlantic.pharosscan.xyz/tx/0x67ce606277f2dfd9aa7e078cab08d529fe34ed8a8f120f791e4f66b7dae3ba5c) · [Evidence](evidence/atlantic-faucet-registration.json)

## Verify contract source

Compile the deployed source with the pinned compiler and EVM version in `foundry.toml`. For the published playground, use the historical checkout from the previous section. Generate the standard JSON input below, substituting the actual contract address. Select compiler 0.8.30, then submit the input and the contract selection in Atlantic Explorer. If requested, supply the recorded WelcomeSponsor constructor arguments or the onboarding address used to create SponsoredPlayground. Confirm the published source on each address page. [Atlantic Explorer verifier](https://atlantic.pharosscan.xyz/verify-contract)

```sh
mkdir -p data
forge verify-contract --show-standard-json-input <SPONSOR_ADDRESS> contracts/WelcomeSponsor.sol:WelcomeSponsor > data/WelcomeSponsor.standard.json
forge verify-contract --show-standard-json-input <ONBOARDING_ADDRESS> contracts/WelcomeOnboarding.sol:WelcomeOnboarding > data/WelcomeOnboarding.standard.json
forge verify-contract --show-standard-json-input <FIXTURE_ADDRESS> contracts/BoundaryFixture.sol:BoundaryFixture > data/BoundaryFixture.standard.json
forge verify-contract --show-standard-json-input <PLAYGROUND_ADDRESS> contracts/SponsoredPlayground.sol:SponsoredPlayground > data/SponsoredPlayground.standard.json
```

## Run the production app

Copy the values named in `.env.example` to `.env.local`. Use the manifest's sponsor, onboarding, and sponsor deployment block. Set `MONGODB_URI` to MongoDB Atlas or a local MongoDB replica set, then run `npm run db:init`. Choose the sponsorship mode and share the `/demo` URL. The source can also run locally with the same setup.

```sh
npm run build
npm start
```

### Public FaucetSponsor registration

Set `DEMO_FAUCET_WARMUP=1` to enable public registration via wallet sign-in. An already-active, unregistered Atlantic EOA can go straight to registration at its current PHRS balance when FaucetSponsor is available.

To fund fresh wallets, set `DEMO_OPERATOR_PRIVATE_KEY` to the demo enroller's EOA key and fund that wallet with PHRS. The default warmup grant is 0.001 PHRS. Budget 0.001042 PHRS for the default grant and its maximum first-transfer fee at a 1 gwei base fee. The server checks the operator's balance after accounting for grants and fees reserved for pending funding transfers. Each fresh wallet signs its own return transfer. The unused grant replenishes the operator when the transfer confirms, and the Guide then offers registration at 0 PHRS.

The Guide reads one-time registration eligibility from WelcomeOnboarding. The backend validates the native call against the campaign FaucetSponsor and reconciles the finalized approval and registry debit. Warmup fees are recorded separately from WelcomeSponsor spending. [FaucetSponsor](https://atlantic.pharosscan.xyz/address/0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356) · [Judge steps](DEMO_SCRIPT.md)

The Guide offers the test after registration when a playground is configured. If `WELCOME_ONBOARDING_ADDRESS` matches the published manifest, leave `WELCOME_PLAYGROUND_ADDRESS` unset to use the manifest's playground. For a different onboarding deployment, set `WELCOME_PLAYGROUND_ADDRESS` to its finalized companion. Check that the companion's `onboarding()` matches `WELCOME_ONBOARDING_ADDRESS`. [Companion deployment](#deploy-the-playground-companion)

### Private WelcomeSponsor demo

Omit `DEMO_FAUCET_WARMUP` or set it to `0` to use WelcomeSponsor vouchers and quotas. Supply one random invite per judge in the comma-separated `DEMO_INVITES` setting. Set `WELCOME_VAULT_MIN_WEI` and `WELCOME_VAULT_FEE_CAP_WEI` to the minimum and fee cap verified by the funded pilot. Quote issuance requires the live registry fee cap to match this setting. Let outstanding grants and returns settle before switching modes.

### WelcomeSponsor admission trial

The first 0.001 PHRS deposit and Account A's one-attempt grant finalized. The live `canPay` preview approved the fixture call. Atlantic returned `TX_SPONSOR_BELOW_WATER_LEVEL` at submission, with no receipt. The vault retained 0.001 PHRS and Account A still had one unused attempt. A funded native pilot is needed to determine the exact admission floor and run the full A/B/C verification. [Deposit receipt](https://atlantic.pharosscan.xyz/tx/0xb284dd110498ebf4a25add7553604f85deba1e511f6b07825c8a1d22249fd930) · [Account A grant](https://atlantic.pharosscan.xyz/tx/0xd1de5a90d216d4d95544e0aba4319330968ddab9db4a9a945badde94af27a430) · [Admission evidence](evidence/atlantic-custom-admission.json)

### Verify a hosted registration

The command below verifies the earlier public registration run. Pass the finalized activation grant, balance return, and registration hashes in that order. Use the deployment manifest for the app that issued the grant.

```sh
ATLANTIC_EVIDENCE_DIR="$(mktemp -d)" npm run verify:atlantic -- --hosted-proof \
  0xe58f82a9b870a263e60fc017936ef79da64bf7a84313cce2d37d4cd0c6fb80d2 \
  0x625d84f2263a27832e54dc09cdc36cf2ede3b38960b3f8183365cb2f76e64889 \
  0xaf29c6aa1879d3aefbc8ebf39dc32113b8a1d37896d837851bca701982a37ad2
```

The verifier uses public RPC reads to check the grant and return transfers, historical wallet balances and nonces, matching approval and registration events, and the exact FaucetSponsor registry debit. The command saves the result outside the repository. [Hosted receipts and verifier output](TEST_REPORT.md#production-browser-verification)

### Verify the assigned-wallet receipts

The comparison uses FaucetSponsor for A's expected application revert and B's successful fixture call. C's ordinary transaction calls the deployed WelcomeSponsor and checks the zero-allowance denial. A and B each had one reserved WelcomeSponsor attempt throughout the comparison.

```sh
npm run verify:atlantic -- --assigned-proof \
  0xd64ec54578c5926a9861a576bbe98039027880a188d52b4977db1d0f57c2b1dc \
  0x020bba2b53fb1f2b9cada553e6869f929ecb02858516983b08a0089884eebaa0 \
  0xe3d90f526883d2f3cbc8c7281086a184056ec14bafec072d754485a0d6e368c4
```

The verifier reads finalized receipts, payer approvals, account balances, registry debits and historical policy quotas using only the public RPC. The funded WelcomeSponsor run in the CLI section covers a policy-sponsored revert and policy-sponsored B control. [Assigned-wallet results](TEST_REPORT.md#assigned-wallet-verification)

## Vercel hosting

The account-key import build from commit `b592b0e` was created through the Vercel deployment API as production deployment `dpl_e4sNgfucGxxopA5zj9Te9cRuJtjW`. Vercel promoted it to `pharos-welcome.vercel.app`; `/`, `/demo`, `/admin`, and `/api/config` each returned HTTP 200. The hosted Guide exposes **Other wallet options → Import account key** for extensions such as Rabby and current MetaMask that reject raw `eth_sign`, while keeping the connected address and downloading an encrypted backup. [Live app](https://pharos-welcome.vercel.app) · [Vercel deployment](https://vercel.com/sudodave/pharos-welcome/e4sNgfucGxxopA5zj9Te9cRuJtjW) · [Hosted configuration](https://pharos-welcome.vercel.app/api/config)

The browser-wallet signing build from commit `30a1a53` was created through the Vercel deployment API as production deployment `dpl_KpBpwRbHDcBz7WBmajQjVv6w5fLk`. Vercel promoted it to `pharos-welcome.vercel.app`. The hosted configuration reports the SponsoredPlayground at `0x75eee9a3cee423cf2e92435c27e2cb5d89a3dcad`; `/`, `/demo`, and `/admin` each returned HTTP 200. A connected browser wallet now advances to **Join sponsorship**, signs the session challenge and native `0x53` digest, and submits the registration without being redirected to a generated test wallet. Wallets that only produce prefixed message signatures are rejected before broadcast. [Live app](https://pharos-welcome.vercel.app) · [Vercel deployment](https://vercel.com/sudodave/pharos-welcome/KpBpwRbHDcBz7WBmajQjVv6w5fLk) · [Hosted configuration](https://pharos-welcome.vercel.app/api/config)

The playground release from commit `b3d3a70` became Ready in production as deployment `dpl_HxhrGfp2j2j2x2z72bQCMT23rYrS`. Vercel assigned the production alias `pharos-welcome.vercel.app`. The release discovers the deployed test contract through the published manifest. [Hosted Guide](https://pharos-welcome.vercel.app/demo) · [Vercel deployment](https://vercel.com/sudodave/pharos-welcome/HxhrGfp2j2j2x2z72bQCMT23rYrS)

The earlier public registration deployment `dpl_FPSBgDZLpRyT1LrArjLGsuX5ceXz` from commit `4b25405` became Ready at `https://pharos-welcome.vercel.app`. The hosted Guide accepted an activation request with an empty JSON body and completed a zero-PHRS FaucetSponsor registration. [Hosted demo](https://pharos-welcome.vercel.app/demo) · [Browser and Atlantic evidence](evidence/atlantic-browser-public-warmup.json)

The invite-only production deployment `dpl_GiA1PV1eRr8R2qHjGP61tFgr51YS` from commit `75d5965` was Ready. The public origin is `https://pharos-welcome.vercel.app`. The landing page, judge demo, and sponsor console each returned HTTP 200. The Atlas-backed app reported `configured: true` and used the public Atlantic RPC. [Hosted app](https://pharos-welcome.vercel.app) · [Judge demo](https://pharos-welcome.vercel.app/demo) · [Hosted configuration](https://pharos-welcome.vercel.app/api/config)

Deployment `dpl_5DWzkqDiWThoAz4oq1Bh38jCF9am` from commit `1137f30` became Ready and the production judge page served the verified browser receipt. [Judge demo](https://pharos-welcome.vercel.app/demo)

The demo operator received a finalized 0.002 PHRS top-up before the production Chromium run. The operator sent a 0.001 PHRS activation grant, and the wallet returned 0.000979 PHRS before submitting its sponsored registration. [Operator funding](https://atlantic.pharosscan.xyz/tx/0x31c327007c43a6bada2f5b9e3370e1b933e106b87011cd6087b5c63914069293) · [Hosted browser evidence](evidence/atlantic-browser-warmup.json)

The Atlas CLI created project **Pharos Welcome** and the free M0 cluster **pharos-welcome** in AWS US East. The app uses database `pharos_welcome` with a database-scoped read/write user. The local connection settings belong in the ignored `.env.local` file.

Use Atlas CLI for the cluster, database user, and network access. Use the app's `db:init` command to create the database collections and indexes. The app requires a replica set or sharded cluster for transactions. To inspect an existing setup, set `ATLAS_PROJECT_ID` to your project ID and run:

```sh
atlas auth login
atlas clusters describe pharos-welcome --projectId "$ATLAS_PROJECT_ID"
atlas dbusers list --projectId "$ATLAS_PROJECT_ID"
atlas accessLists list --projectId "$ATLAS_PROJECT_ID"
npm run db:init
```

This deployment started with a fresh Atlas database. The retired local SQLite database contained only expired request counters when checked. For an installation with active enrollments or signed operations, stop the old workers and transfer that state before redirecting traffic to Atlas. Finalized logs can rebuild the ledger. Invite assignments and unsubmitted operations need the stored records.

Set these server-side variables in the intended Vercel environment.

| Variable | Value |
| --- | --- |
| `APP_ORIGIN` | The exact HTTPS origin judges will open. |
| `MONGODB_URI` | The authenticated Atlas `mongodb+srv://` connection string using TLS. |
| `MONGODB_DB` | The environment's database name. The default is `pharos_welcome`. |
| `CRON_SECRET` | A random secret for the indexer route. Vercel sends it as a bearer token. |
| Atlantic and app settings | Use the contract addresses, sponsor deployment block, Atlantic RPC, and settings for the chosen sponsorship mode. |

Use separate databases and separate Atlantic sponsor deployments with dedicated operators for writable preview and production environments. Nonce reservations and worker leases are scoped to the database. A preview that needs only the interface can omit `ATLANTIC_RPC_URL`. Add the deployment's outbound network access in Atlas before running the hosted smoke test. The hosted runtime returns a storage error when its shared database is missing or unavailable. [MongoDB Atlas driver connections](https://www.mongodb.com/docs/drivers/node/current/connect/connection-targets/) · [Atlas IP access lists](https://www.mongodb.com/docs/atlas/security/ip-access-list/)

Active wallet, admin, and transaction requests schedule a bounded indexer batch. A shared lease allows one worker per deployment namespace and persists progress across invocations. The production schedule in `vercel.json` calls `/api/cron/indexer` daily for limited progress during inactivity. Active traffic schedules more frequent batches. An invocation returns `complete`, `skipped` when another worker holds the lease or the job is cooling down, or `retry` when processing should resume on the next call. [Vercel Cron](https://vercel.com/docs/cron-jobs)

After deploying, open **Start onboarding** at the configured origin. For public warmup, create a test wallet, request activation, sign the return, and register. An already-active wallet can register directly. With the playground configured, confirm that registration unlocks **Run a test**, then inspect the finalized receipt, payer, and remaining allowance. For the private demo, exercise invite redemption. Reopen a pending transaction from a new session and verify its receipt and fee attribution in the app and Atlantic Explorer.

For the public Vercel Hobby deployment, Atlas documents `0.0.0.0/0` in the dedicated Pharos Welcome project's IP access list because Vercel uses dynamic outbound addresses. Keep the database-scoped credentials and the TLS SRV connection. A hosted request to `/api/config` must return HTTP 200 with `configured: true` before testing wallet sign-in. [Atlas Vercel access lists](https://www.mongodb.com/docs/atlas/reference/partner-integrations/vercel/#std-label-vercel-access-lists) · [Hosted configuration check](https://pharos-welcome.vercel.app/api/config)

The prior release passed that check after the access entry was added through Atlas CLI. The hosted Guide read the confirmed wallet state, the sponsor console opened with an owner signature, and the cron route completed an index batch. [Prior hosted checks](TEST_REPORT.md#prior-hosted-release)

Before judging, disable the boundary fixture selector through the owner console after collecting its receipts. Activate the pause control if you need to stop new sponsored approvals. Resume after the issue is resolved and the current settings pass preflight.

To reclaim vault funds, pause approvals and have the owner call `requestVaultWithdrawal(amount)`. Read the Registry's `withdrawalOf(sponsor)` and wait for its readiness time, then call `claimVaultWithdrawal()` and `recoverWithdrawnFunds(recipient, amount)` as the owner. Test the registry's delay and payout with the live pilot before relying on this procedure.
