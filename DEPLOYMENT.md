# Atlantic deployment

Use only Atlantic testnet wallets under your control and a dedicated ZAN or Alchemy Atlantic endpoint. The signer must have gas for deployment and a registry deposit. At a 1 gwei fee cap the current working estimate for the deposit floor is 20 PHRS. Allow headroom and validate the amount with a successful pilot. The deployment prints the vault balance separately from confirmation of sponsorship. [Atlantic network](https://docs.pharos.xyz/getting-started/network/atlantic-testnet) · [ZAN](https://docs.pharos.xyz/tooling-and-infrastructure/rpc/zan) · [Alchemy](https://docs.pharos.xyz/tooling-and-infrastructure/rpc/alchemy)

## Confirmed Atlantic deployment

| Contract | Source-verified address | Finalized deployment |
| --- | --- | --- |
| WelcomeSponsor | [`0x45fc05647810e97054a80b0d1f878d644b4ace08`](https://atlantic.pharosscan.xyz/address/0x45fc05647810e97054a80b0d1f878d644b4ace08) | [Block 34190545](https://atlantic.pharosscan.xyz/tx/0xacf232bffab9c72d8a2cd687663ed178f94f341a4e0d571db3bfb09394044e05) |
| WelcomeOnboarding | [`0xcd898ad71787c932c1ebe00ed1d20de3eeae7aca`](https://atlantic.pharosscan.xyz/address/0xcd898ad71787c932c1ebe00ed1d20de3eeae7aca) | [Block 34190528](https://atlantic.pharosscan.xyz/tx/0x5bbb6a98e029bae26a305f2a58412f5f6526cf737a53c135225c9a8cf36371b0) |
| BoundaryFixture | [`0xe82128e45d0550aa7bf78f61f0a5a9c8ad73b3e6`](https://atlantic.pharosscan.xyz/address/0xe82128e45d0550aa7bf78f61f0a5a9c8ad73b3e6) | [Block 34190537](https://atlantic.pharosscan.xyz/tx/0xb9c6c7a76704b904f56c26f9cccf16f056634485d7cb619ae98a857d4e1c9082) |

The deployments finalized in ordinary transactions using the official public RPC. PharosScan's SocialScan command API accepted each contract's standard JSON source verification. The vault remains unfunded. The public bytecode check is reproducible with `forge build && npm run verify:contracts`. [Receipt and bytecode evidence](evidence/atlantic-deployments.json) · [SocialScan verification API](https://thehemera.gitbook.io/explorer-api/verify-smart-contract/verify-smart-contract/verify-with-socialscan-api)

## Confirmed sponsor configuration

The owner enabled the registration, welcome badge, and boundary fixture selectors. Each rule allows up to 220,000 gas at a fee cap of 1 gwei. The separate registry fee cap is also 1 gwei. All four transactions finalized. The setup used 0.000217932 PHRS, leaving 0.007279636 PHRS in the deployer wallet. The registry reported 0 PHRS locked after setup. [Registration rule](https://atlantic.pharosscan.xyz/tx/0x8d725068e49a8737d9911bd20ee716be02e854ce5aa428cf3524c2a26e680a9d) · [Badge rule](https://atlantic.pharosscan.xyz/tx/0x5763602321615a59dd311144c46027691c35ebbee5aa1cfad9ec5f97bd23d154) · [Fixture rule](https://atlantic.pharosscan.xyz/tx/0xdd3a452d0ffde79f56b4a587785ba66ab8ff08132f42255a429b1a681b9367a5) · [Registry cap](https://atlantic.pharosscan.xyz/tx/0x60410e410153ff184a1d58bebf1712d170533bed349faf1ba5f340299c0a34e5)

## Configure the CLI

Keep a private environment file outside the repository with restrictive permissions. Use separate Atlantic testnet keys for the owner, voucher issuer, demo operator, and A/B/C verification wallets. The demo operator needs ordinary PHRS for grants and enrollment. The issuer signs off-chain. Use a separate warmup wallet so pilot wallet A stays fresh.

| Variable | Use |
| --- | --- |
| `ATLANTIC_RPC_URL` | Dedicated endpoint with native transaction fields, finalized reads, archive balances and `eth_getProof.isExist`. |
| `ATLANTIC_OPERATOR_KEY` | Owner/deployer testnet key. |
| `VOUCHER_ISSUER_PRIVATE_KEY` | Off-chain voucher issuer testnet key. |
| `DEMO_OPERATOR_PRIVATE_KEY` | Activation grant funder and on-chain demo enroller. |
| `ATLANTIC_VAULT_FUND_PHRS` | Decimal PHRS to lock. Confirm the floor on the pilot. |
| `ATLANTIC_FEE_CAP_WEI` | Registry and initial rule fee cap. Defaults to 1 gwei. |
| `ATLANTIC_NATIVE_CALLER` | Optional verified protocol callback caller. Defaults to the draft's sender binding. |
| `ATLANTIC_A_KEY`, `ATLANTIC_B_KEY`, `ATLANTIC_C_KEY` | Controlled role keys for incremental live proof. B must be unregistered and sponsorship-ready with zero native balance at the control call. |
| `ATLANTIC_DEPLOYMENT_JSON`, `ATLANTIC_EVIDENCE_DIR` | Override the default deployment manifest and evidence directory. |

```sh
npm ci
forge build
node --env-file=/absolute/private/atlantic.env --import tsx scripts/deploy-atlantic.ts
node --env-file=/absolute/private/atlantic.env --import tsx scripts/verify-atlantic.ts --pilot
node --env-file=/absolute/private/atlantic.env --import tsx scripts/verify-atlantic.ts
```

Use `npm run deploy:atlantic -- --contracts-only` to create the three contracts and save the manifest before vault funding. This mode accepts the official public Atlantic RPC and checks the estimated upper bound before broadcasting. Use `npm run deploy:atlantic -- --configure-only` to finalize the allowlist rules and registry fee cap for the deployed contracts without a vault deposit. The command accepts the official public Atlantic RPC for these ordinary owner transactions, checks gas estimates, and records each hash before waiting for finality. Resume with the default deploy command and the dedicated endpoint to fund the vault.

The equivalent npm entry points are `npm run deploy:atlantic`, `npm run verify:atlantic -- --pilot`, and `npm run verify:atlantic` with the environment already loaded. For the campaign warmup use `npm run verify:atlantic -- --warmup` with your activated warmup key set as `ATLANTIC_A_KEY`. Run each verification mode once against its starting state. Review the manifest and saved hashes after provider errors before retrying. The deployment resumes its recorded steps.

Review `deployments/atlantic.json` and the pilot and boundary JSON files under `evidence/`. Require recorded confirmation, exact fee reconciliation, and a successful B control before treating the demonstration as live. Preserve those public artifacts alongside the fee write-up in the submission. Compare historical registry balances around the receipt block when reproducing fee evidence.

## Verify contract source

Compile with Foundry using the pinned compiler and EVM version in `foundry.toml`. For each deployment, generate the standard JSON input below, substituting its actual address. Select compiler 0.8.30, then submit the input and the contract selection in Atlantic Explorer. Supply the recorded constructor arguments for the sponsor if the verifier requests them. Confirm the published source on each address page. [Atlantic Explorer verifier](https://atlantic.pharosscan.xyz/verify-contract)

```sh
mkdir -p data
forge verify-contract --show-standard-json-input <SPONSOR_ADDRESS> contracts/WelcomeSponsor.sol:WelcomeSponsor > data/WelcomeSponsor.standard.json
forge verify-contract --show-standard-json-input <ONBOARDING_ADDRESS> contracts/WelcomeOnboarding.sol:WelcomeOnboarding > data/WelcomeOnboarding.standard.json
forge verify-contract --show-standard-json-input <FIXTURE_ADDRESS> contracts/BoundaryFixture.sol:BoundaryFixture > data/BoundaryFixture.standard.json
```

## Run the production app

Copy the values named in `.env.example` to `.env.local`. Use the manifest's sponsor, onboarding, and sponsor deployment block. Set `MONGODB_URI` to MongoDB Atlas or a local MongoDB replica set, run `npm run db:init`, and generate one random invitation per judge. Set `WELCOME_VAULT_MIN_WEI` and `WELCOME_VAULT_FEE_CAP_WEI` to the minimum and fee cap verified by the pilot. Quote issuance requires the live registry fee cap to match this setting. Give judges their invite and the `/demo` URL. The source can also run locally with the same setup.

```sh
npm run build
npm start
```

## Vercel hosting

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
| Atlantic and app settings | Use the addresses, sponsor deployment block, dedicated RPC, pilot-verified vault floor and fee cap, operator and issuer keys, and invite codes described above. |

Use separate databases and separate Atlantic sponsor deployments with dedicated operators for writable preview and production environments. Nonce reservations and worker leases are scoped to the database. A preview that needs only the interface can omit `ATLANTIC_RPC_URL`. Add the deployment's outbound network access in Atlas before running the hosted smoke test. The hosted runtime returns a storage error when its shared database is missing or unavailable. [MongoDB Atlas driver connections](https://www.mongodb.com/docs/drivers/node/current/connect/connection-targets/) · [Atlas IP access lists](https://www.mongodb.com/docs/atlas/security/ip-access-list/)

Active wallet, admin, and transaction requests schedule a bounded indexer batch. A shared lease allows one worker per deployment namespace and persists progress across invocations. The production schedule in `vercel.json` calls `/api/cron/indexer` daily for limited progress during inactivity. Active traffic schedules more frequent batches. An invocation returns `complete`, `skipped` when another worker holds the lease or the job is cooling down, or `retry` when processing should resume on the next call. [Vercel Cron](https://vercel.com/docs/cron-jobs)

After deploying, open the app at the configured origin. Exercise sign-in, invite redemption, and reopening a pending transaction from a new browser session. Check that the receipt and attribution progress through the shared database, then verify the transaction in Atlantic Explorer.

Before judging, disable the boundary fixture selector through the owner console after collecting its receipts. Activate the pause control if you need to stop new sponsored approvals. Resume after the issue is resolved and the current settings pass preflight.

To reclaim vault funds, pause approvals and have the owner call `requestVaultWithdrawal(amount)`. Read the Registry's `withdrawalOf(sponsor)` and wait for its readiness time, then call `claimVaultWithdrawal()` and `recoverWithdrawnFunds(recipient, amount)` as the owner. Test the registry's delay and payout with the live pilot before relying on this procedure.
