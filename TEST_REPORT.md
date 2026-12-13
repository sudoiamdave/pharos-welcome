# Test report

## Full-stack audit remediation

The adversarial audit used `af80e22280ca245a184dc23dedda4c909ab61f18` as its source baseline. It traced the landing and Guide, sponsor console, receipt recovery, native transaction helpers, contracts, and deployment CLIs end to end. Regression coverage accompanies the critical and high severity fixes and the state-changing paths below.

| ID | Severity | Layer | Defect | Status |
| --- | --- | --- | --- | --- |
| BUG-001 | HIGH | SDK | Deployment saved owner transaction hashes only after the send response, so a lost response could resend with a fresh nonce. | Fixed by journaling exact signed bytes, validating the saved intent, and reconciling receipts before rebroadcast. |
| BUG-002 | HIGH | Backend | The warmup outbox ignored retryable refusals and expired quotes, so unchanged signed bytes could be rejected forever. | Fixed by marking non-indexed refusals and expired quotes re-quotable under the existing authorization and attempt cap. |
| BUG-003 | MEDIUM | Backend | A transient operator RPC failure was treated as a definitive rejection and could delete the only signed activation transfer. | Fixed by keeping temporary transport and admission errors in the recoverable outbox state. |
| BUG-004 | MEDIUM | Backend | Fee attribution stopped retrying a canonical sponsor approval once an unresolved evidence snapshot existed. | Fixed by retrying unresolved payers by canonical approval and preserving verified attribution. |
| BUG-005 | MEDIUM | SDK | Native signing re-read mutable transaction fields after awaiting the signer. | Fixed by snapshotting validated fields and the signer address before the first await. |
| BUG-006 | MEDIUM | Frontend | Browser API requests had no deadline, and invalid success bodies were coerced into typed results. | Fixed with bounded fetches and body reads, caller cancellation, and typed transport, timeout, and invalid-response errors. |
| BUG-007 | MEDIUM | UX Flow | Closing the wallet dialog could still commit a delayed provider account result. | Fixed by guarding the provider state update with the current connection operation. |
| BUG-008 | MEDIUM | Frontend | Concurrent sponsor-console refreshes could let an older response replace newer dashboard data. | Fixed by superseding stale refreshes, including their error paths. |
| BUG-009 | MEDIUM | Frontend | The Guide trusted the broadcast response hash and left errors beside later authoritative receipts. | Fixed by correlating responses and receipts with the hash of the signed bytes and clearing uncertain state on confirmation. |
| BUG-010 | MEDIUM | SDK | Verification CLIs wrote proof hashes after dispatch or finality, losing evidence when a later read failed. | Fixed by journaling signed hashes before sending and preserving partial submission evidence. |
| BUG-011 | MEDIUM | Backend | JSON body reads could wait indefinitely on stalled upstream I/O. | Fixed with a five-second body deadline, abort handling, a byte bound, and reader release. |
| BUG-012 | MEDIUM | Backend | An invalid optional signer scalar escaped settings parsing and broke public status reads. | Fixed by treating unusable optional keys as unavailable signers without exposing key material. |
| BUG-013 | LOW | SDK | Receipt and transaction lookups compared textual hashes, so letter case changed the result. | Fixed by canonical lowercase hash keys and byte-equivalent comparisons. |
| BUG-014 | LOW | Contract | SponsoredPlayground accepted a no-code onboarding target and failed later at registration reads. | Fixed with a constructor code check and a Foundry regression test. |
| BUG-015 | LOW | SDK | Deployment manifests and evidence paths bypassed shared validation and output handling. | Fixed with schema validation at the boundary and shared artifact, evidence, and RPC helpers. |

The post-remediation review found two more recovery gaps, both fixed here.

| ID | Severity | Layer | Defect | Status |
| --- | --- | --- | --- | --- |
| BUG-016 | MEDIUM | Frontend | A delayed sign-in or logout response could overwrite the browser session after the wallet changed. | Fixed by serializing authentication requests and threading an abort signal through `signIn` and both wallet flows. |
| BUG-017 | MEDIUM | SDK | Deployment recovery could stop at an RPC lookup error before checking whether the journaled transaction had already finalized. | Fixed by checking receipt and transaction lookups before rebroadcast and after an already-included send error. |

### Verification after remediation

| Check | Result |
| --- | --- |
| `npm run typecheck` | Passed with no TypeScript errors. |
| `npm test -- --no-file-parallelism` | 107 Vitest tests passed across 10 files against an isolated MongoDB replica set, including browser-sent activation sweeps validated by transaction hash and account-key import. |
| `npm run test:coverage` | 103 tests passed. V8 reported 90.63% line, 83.93% branch, 86.92% statement, and 93.96% function coverage. |
| `npm run test:contracts` | 19 Foundry tests passed, including 256-run fuzzing for sponsor approvals. |
| `npm run build` | Next.js production build and TypeScript checking passed. |
| `npm run test:e2e -- --workers=2` | All 33 Chromium tests passed. Coverage proves a browser wallet signs the session challenge plus the raw native digest and reaches broadcast; a prefixed-only wallet is rejected before broadcast; and importing an account key keeps the exact address while downloading an encrypted backup. |
| `npm audit --audit-level=moderate` | Reported zero vulnerabilities. |
| `npm run verify:contracts` | Matched the current creation input and runtime bytecode of all four deployments, including the audit-hardened `SponsoredPlayground` at `0x75eee9a3cee423cf2e92435c27e2cb5d89a3dcad` in block 34,506,529. [Deployment evidence](evidence/atlantic-deployments.json) |
| `npm run verify:atlantic -- --assigned-proof ...` | Re-verified the recorded Account A application revert, Account C direct policy denial, Account B successful control, FaucetSponsor fee settlement, and unchanged A/B/C quotas against the public RPC. [Assigned-wallet evidence](evidence/atlantic-assigned-comparison.json) |

### Boundary submission criteria

| Requirement | Result |
| --- | --- |
| Boundary-verification script | `scripts/verify-atlantic.ts --assigned-proof` reads the three finalized receipts, payer approvals, sender balances, registry debits, and historical quota snapshots from the public RPC. |
| Two boundary cases with confirmed receipts | Account A's application revert finalized with status `0x0` while FaucetSponsor paid the fee. Account C's direct `willPay` call returned `false`, emitted no approval, and paid its own fee. |
| Account B control | Account B's sponsored fixture call finalized with status `0x1`, emitted the `Recorded` event for B and value 1, and left B's one reserved WelcomeSponsor attempt usable. |
| Independent reproduction | The command and all three hashes are documented in [DEPLOYMENT.md](DEPLOYMENT.md#verify-the-assigned-wallet-receipts). The rerun completed successfully and rewrote the evidence file from public-chain state. |

Changed files: `contracts/SponsoredPlayground.sol`, `test/SponsoredPlayground.t.sol`, `src/components/{admin-console,use-onboarding,wallet-dialog,wallet-provider}.tsx`, `src/lib/{model,native}.ts`, `src/server/{chain,config,db,enrollment,http,indexer,operations,sponsorship}.ts`, `scripts/{atlantic,check-deployments,deploy-atlantic,deployment-step,verify-atlantic}.ts`, `tests/{atlantic-cli,backend-routes,backend,client-api,configured-backend,indexer,native}.test.ts`, `e2e/{admin-review,wallet-flow}.spec.ts`, `DEPLOYMENT.md`, and this report.

The sections below record earlier release snapshots and remain for historical evidence.

## Sequential Guide checks

Playwright passed 26 tests. The new visitor journey at 320 px creates a fresh test wallet with an encrypted backup, then progresses through activation, on-chain registration, test submission, and receipt. API fixtures verify that the same new address signs the activation return and both native `0x53` envelopes. They exercise pending and failed receipts, a mismatched quote target, and exhausted test allowance. [Browser test](e2e/wallet-flow.spec.ts)

Vitest passed 77 tests against an isolated MongoDB replica set. V8 reported 89.92% line coverage and 83.53% branch coverage across the measured library and server modules. Foundry passed all 18 contract tests. The production build, TypeScript check, and npm audit also passed.

The production deployment of `bec4bfd` used the public Atlantic RPC. At 390 px, Chromium created wallet `0x92d0b33fb3F90483F8aE24cf0Fed7d789D9e0b76`, activated it, and returned the unused grant. The wallet held 0 PHRS after activation and after both sponsored actions. FaucetSponsor paid 0.000082473 PHRS for registration in block 34,440,281 and 0.000071622 PHRS for the test in block 34,440,303. The finalized wallet status showed one successful test and two remaining. [Vercel release](https://vercel.com/sudodave/pharos-welcome/GX3JyMtCJhPgzWipd8g7yZB9HUk9) · [Registration receipt](https://atlantic.pharosscan.xyz/tx/0xe2eef17da3ee1598603d40e52209b6e9045678b2aab73eb46fcd2ef9b4013497) · [Test receipt](https://atlantic.pharosscan.xyz/tx/0xd2d91d5c0e09b56bc6fa0e16338e3c454f703e0bd6f8766c91fd36b5cec38a43)

## Playground checks

| Check | Result |
| --- | --- |
| Playwright Chromium suite | 26 tests passed. The browser fixture exercises the registration gate, wrong quote target, signed test, receipt and fee display, and the successful-call counter through both success and failure. |
| `forge test` | 18 tests passed. The playground tests verify the registration gate, the per-wallet counter and event, and the revert on a fourth call. |
| `npm run test:coverage` | 77 tests passed, with 89.92% line and 83.62% branch coverage for the SDK and server. Integration tests cover concurrent submissions, an expired allowance at broadcast, and a matching sender event for fee attribution. |
| `npm run build` | Compiled the Next.js production build and passed TypeScript checking. |
| `npm audit --audit-level=moderate` | Reported 0 vulnerabilities. |
| `npm run verify:contracts` | Matched the finalized creation input and runtime bytecode of all four contracts, including SponsoredPlayground. [Deployment evidence](evidence/atlantic-deployments.json) |

The deployment finalized at Atlantic block 34,404,837. The Vercel playground release became Ready on the existing production alias. The hosted browser smoke timed out while loading `/api/config` from the workspace. [Creation receipt](https://atlantic.pharosscan.xyz/tx/0x4debb44d065bbfb75b7331a8b8d40926e97491e7fa31755e517021732d23ebb9) · [Vercel deployment](DEPLOYMENT.md#vercel-hosting)

The wallet from the earlier hosted registration signed two direct native `0x53` calls to `runTest()`. The proofs match each `TestRun` event to the original sender and verify its balance stayed at 0 PHRS. The exact FaucetSponsor registry debits matched both fees. [Reproduction command](DEPLOYMENT.md#deploy-the-playground-companion) · [Atlantic evidence](evidence/atlantic-playground.json)

| Call | Finalized block | Verified fee | On-chain count |
| --- | --- | --- | --- |
| [First test](https://atlantic.pharosscan.xyz/tx/0x268ef800b014531c5b9695b2a5c9950698888b84073eb4021126f29e23e03f9d) | 34,406,356 | 0.000071622 PHRS paid by FaucetSponsor | 0 → 1 |
| [Second test](https://atlantic.pharosscan.xyz/tx/0x67fa895a749bafdc5561264e99b1399395cd9b79be5b191ed589bb484bfc48b5) | 34,406,396 | 0.000054522 PHRS paid by FaucetSponsor | 1 → 2 |

## Public activation checks

| Check | Result |
| --- | --- |
| `npm run test:e2e -- --workers=1` | 25 Chromium tests passed. Browser fixtures exercised fresh public activation and its signed return, private invite activation, and the message shown when activation funding is unavailable. |
| `npm run test:coverage` | 75 tests passed with 89.90% line and 82.93% branch coverage for the SDK and server. The suite exercised session-authenticated public activation, direct registration quotes for funded active wallets, and concurrent grant and registration requests. |
| `npm run build` | Compiled the Next.js production build and passed TypeScript checking. |
| `npm run test:contracts` | 16 tests passed, including 256 fuzz runs. |
| `npm audit` | The npm registry's advisory endpoint failed to respond on both attempts. |

## Prior landing and invite-only warmup checks

| Check | Result |
| --- | --- |
| `npm run test:e2e -- --workers=2` | 23 Chromium tests passed. Coverage includes wallet connection and network switching, activation and its balance return, native signing, fee payer and allowance display, pending and failed receipts, owner sign-out and receipt retry, keyboard navigation, mobile layout, and media fallbacks. |
| `npm run test:coverage -- --maxWorkers=1` | 70 tests passed. SDK and server coverage reached 88.91% of lines, 85.38% of statements, 92.06% of functions, and 82.73% of branches. Tests use a local MongoDB replica set and RPC fixtures. |
| `npm run build` | Compiled the production Next.js application and passed TypeScript checking. |
| `forge test` | 16 contract tests passed, including 256 fuzz runs. |
| Desktop scene in Chromium | Decoded all 241 original video frames and scrubbed forward and backward. Checked native capture after disabling Worker. Phones, reduced motion, and unavailable video use stills. |

The suite waits for the application document before exercising wallet controls. Separate scene tests verify media loading and fallback. Earlier parallel runs hit test timeouts while waiting on external assets or while browser and database coverage ran together. The commands above passed in sequence.

The warmup fixture covers two invites that share the same unsigned transaction fields, bounded retries after an RPC refusal, a finalized rejection, and fee reconciliation across approvals in the same block.

## Production browser verification

The earlier public registration deployment `dpl_FPSBgDZLpRyT1LrArjLGsuX5ceXz` from commit `4b25405` served public onboarding with MongoDB Atlas and the public Atlantic RPC. Chromium connected a fresh wallet at `0x604f1fa2e11478968c89Db6B2E4C152928AEACA6`. The Guide had no invite field and sent `{}` to `/api/enroll`, which returned HTTP 202. The 0.001 PHRS grant activated the wallet. The wallet signed a return of 0.000979 PHRS and held 0 PHRS before registration. [Hosted demo](https://pharos-welcome.vercel.app/demo) · [Activation grant](https://atlantic.pharosscan.xyz/tx/0xe58f82a9b870a263e60fc017936ef79da64bf7a84313cce2d37d4cd0c6fb80d2) · [Balance return](https://atlantic.pharosscan.xyz/tx/0x625d84f2263a27832e54dc09cdc36cf2ede3b38960b3f8183365cb2f76e64889)

The `0x53` registration finalized in block 34,384,906. FaucetSponsor paid 0.000082473 PHRS and the wallet's balance stayed at 0 PHRS. The Guide showed **Sponsored transaction confirmed** and **0 of 1 registrations** remaining. [Registration receipt](https://atlantic.pharosscan.xyz/tx/0xaf29c6aa1879d3aefbc8ebf39dc32113b8a1d37896d837851bca701982a37ad2) · [Browser and settlement evidence](evidence/atlantic-browser-public-warmup.json) · [Reproduction command](DEPLOYMENT.md#verify-a-hosted-registration)

### Earlier invite-only proof

The invite-only production deployment `dpl_GiA1PV1eRr8R2qHjGP61tFgr51YS` from commit `75d5965` was Ready. `/`, `/demo`, and `/admin` returned HTTP 200. The Atlas-backed API reported `configured: true` and used the public Atlantic RPC. [Hosted demo](https://pharos-welcome.vercel.app/demo) · [Hosted configuration](https://pharos-welcome.vercel.app/api/config)

The hosted Chromium run unlocked a fresh wallet at `0x1FA487Cc99291E7838d7200814efc7cc2E0F37AE`, redeemed an invite, and signed the balance return and registration. A separate 0.002 PHRS operator top-up finalized before the 0.001 PHRS activation grant. The wallet returned 0.000979 PHRS and reached 0 PHRS before registration. The Guide showed **0 of 1 registrations** remaining after confirmation. [Operator funding](https://atlantic.pharosscan.xyz/tx/0x31c327007c43a6bada2f5b9e3370e1b933e106b87011cd6087b5c63914069293) · [Activation grant](https://atlantic.pharosscan.xyz/tx/0x41762cd490650c8c50c4948e2e0faac79e28f5ea3ba16335a75756967d83b410) · [Balance return](https://atlantic.pharosscan.xyz/tx/0xf01d9f303cc1b80554fc04627ece89db5a2f0b7da31e8439900e70db04e4aacb)

The native `0x53` registration was the sole transaction in canonical finalized block 34,375,363. The receipt had status `0x1` and matching FaucetSponsor approval and `Registered` events. The wallet held 0 PHRS before and after the block. The fee for 82,473 gas at 1 gwei matched FaucetSponsor's exact registry debit of 82,473,000,000,000 wei (0.000082473 PHRS). The registry log count for the block was zero. [Finalized block](https://atlantic.pharosscan.xyz/block/34375363) · [Registration receipt](https://atlantic.pharosscan.xyz/tx/0xa342367d6173948ce65eb9713fe8184dfdee2e1251f8bf0ff4b975b57509c0bb) · [Verifier output](evidence/atlantic-browser-warmup.json)

## ChallengeSponsor Step 2 verification

Starter kit `v0.20.0` at commit `9e5d8d6` passed `./lab preflight` on Atlantic chain `688689`. ChallengeSponsor was live and its initial A/B/C quotas were 0.02, 0.01, and 0 PROS. The evidence records the common baseline at block 34,423,757. [Step 2 guide](https://gist.github.com/code-tsao/92d422995552b995c03150009f3c9249) · [Starter kit](https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit/tree/v0.20.0)

| Check | Result | Fee and quota |
| --- | --- | --- |
| C requested `ReferenceApp.run(1)` in a read-only policy preview | `InsufficientBudget` at block 34,423,767 | C had 0 PROS of sponsorship quota. |
| A called `ReferenceApp.run(0)` | Finalized native `0x53` revert at block 34,423,792. [Receipt](https://atlantic.pharosscan.xyz/tx/0x898f224b6f5c6d0090e7bdeb8e1fff1751acac83a6251465099220010964d759) | ChallengeSponsor paid 0.000034233 PROS and reserved 0.0015 PROS. A had 0.0185 PROS of quota left. B still had 0.01 PROS. |
| B called `ReferenceApp.run(1)` | Finalized native `0x53` success at block 34,423,833. [Control receipt](https://atlantic.pharosscan.xyz/tx/0x39e6520e57d35eb90356c8558f9b2517b895f74997c8090a48d286185a857df7) | ChallengeSponsor paid 0.000034266 PROS and reserved 0.00053477 PROS. B had 0.00946523 PROS of quota left. |

Each confirmed receipt contains the matching `QuotaReserved` event. Both sender balances were unchanged, and the vault debits matched `gasUsed × effectiveGasPrice`. For the C check, replay the saved context with the kit's `previewChallengeDecision` helper, using the saved block height for the policy read. [Pinned inputs, balances, and settlement records](evidence/atlantic-step2-boundaries.json)

## Assigned-wallet verification

| Case | Finalized result | Fee attribution |
| --- | --- | --- |
| Account A called `BoundaryFixture.record(0)` | Native `0x53` receipt with status `0x0`. The FaucetSponsor approval remained in the receipt after the application reverted. [Receipt](https://atlantic.pharosscan.xyz/tx/0xd64ec54578c5926a9861a576bbe98039027880a188d52b4977db1d0f57c2b1dc) | The account balance stayed at 0.019979 PHRS. The FaucetSponsor vault debit matched the 0.000059194 PHRS fee. |
| Account C called `WelcomeSponsor.willPay` with its own address and zero quota | Historical simulation returned `false`. The ordinary `0x2` call finalized with status `0x1` and no approval log. [Receipt](https://atlantic.pharosscan.xyz/tx/0x020bba2b53fb1f2b9cada553e6869f929ecb02858516983b08a0089884eebaa0) | C's balance fell by exactly 0.000029932 PHRS. The WelcomeSponsor vault stayed at 0.001 PHRS. |
| Account B called `BoundaryFixture.record(1)` | Native `0x53` receipt with status `0x1`. The `Recorded` event identified B and the value 1. [Control receipt](https://atlantic.pharosscan.xyz/tx/0xe3d90f526883d2f3cbc8c7281086a184056ec14bafec072d754485a0d6e368c4) | B's balance stayed at 0.019979 PHRS. The FaucetSponsor vault debit matched the 0.000060604 PHRS fee. |

A and B each had one unused WelcomeSponsor attempt before and after the comparison. C had zero. The funded WelcomeSponsor pilot still needs its own native revert and B control receipts. [Quota snapshots and settlement evidence](evidence/atlantic-assigned-comparison.json) · [Reproduction command](DEPLOYMENT.md#verify-the-assigned-wallet-receipts)

## Prior hosted release

| Command | Result |
| --- | --- |
| `forge test` | 16 passed, including 256 fuzz runs. |
| `forge coverage --report summary --no-match-coverage '^test/'` | 89.31% contract line coverage, 86.39% statements, 91.67% functions, 55.88% branches. |
| `npm run test:coverage` | 63 passed. The SDK and server modules reached 87.46% lines, 84.31% statements, 91.26% functions, and 81.59% branches. |
| `npm test` | 63 passed, including unfunded-vault eligibility, enrollment rejection, and recovery of an existing activation. |
| `npm run test:e2e` | 15 Chromium tests passed, including the finalized registration proof at 320 px. |
| `npm run typecheck` and `npm run build` | Passed. |
| `npm run db:init` | Connected to Atlas and initialized `pharos_welcome`. Verified indexes across 13 collections. A transaction committed and was visible to a separate client. |
| Production app smoke | `/`, `/demo`, and `/admin` returned HTTP 200. An Atlas-backed wallet session survived a Next.js restart and was revoked by logout. The wallet API read the live Atlantic deployer balance. The owner API returned both enabled onboarding rules at finalized block 34,218,822 before their setup logs were indexed. |
| `npm audit --audit-level=high` | 0 reported vulnerabilities. |
| `forge build && npm run verify:contracts` | Matched all three finalized Atlantic creation inputs and runtime bytecode. The runtime comparison masks compiler-declared immutable locations. The exact creation input independently includes their constructor values. |
| `npm run verify:atlantic -- --faucet-register` | Verified a fresh wallet's grant, zero-balance sweep, native registration, and exact FaucetSponsor debit using the public RPC. [Warmup evidence](evidence/atlantic-faucet-registration.json) |
| Public RPC wallet API smoke | The production app read the live warmup wallet as active and registered with 0 PHRS. The local MongoDB replica-set run passed. The Atlas-backed run passed on retry after an initial storage connection error. |
| Hosted browser smoke | The judge demo showed the recorded receipt and opened Explore at 1440 px and 320 px. A live testnet keyfile unlocked in the hosted Guide, which displayed the registered wallet's 0 PHRS balance and sponsorship status. The owner console rendered the live vault balance and both enabled onboarding rules. |
| Hosted Atlas and auth | After configuring the dedicated Atlas project's access list, `/api/config` returned HTTP 200 with `configured: true`. Wallet and owner sign-in succeeded and logout revoked both sessions. The admin API returned HTTP 401 for a signed-out request and HTTP 403 for the signed-in non-owner. |
| Hosted indexer | The authenticated cron route completed a sync batch. Anonymous requests returned HTTP 401. |

The contract tests cover one-time onboarding, badge requirements, caller and action isolation, voucher binding, wallet and global caps, canonical ordering of competing requests, and a local registry-recovery fixture. TypeScript tests use a loopback MongoDB replica set and local RPC fixtures to exercise concurrent reservations, recovery after reconnect, receipt indexing, and fee reconciliation. Chromium exercises both activation paths with RPC fixtures, pending and confirmed receipt states, disconnection, the network switch, the gallery fallback, and owner policy review. A production-browser check rendered the WebGL gallery and verified the guide at 320 px. Public Atlantic fixtures validate the native envelope's signing digest, transaction hash, and sender.

An earlier coverage run timed out in the pending-queue fixture while the build checks were running. The isolated fixture and two subsequent full coverage runs passed. One Atlas smoke run also timed out. The repeated smoke completed sign-in, dashboard loading, and logout against Atlas.

## Feature status

| Feature | Status | Evidence |
| --- | --- | --- |
| Sponsor policy, onboarding action, boundary fixture | Implemented, tested, deployed and source-verified | Finalized deployment receipts and explorer records in [DEPLOYMENT.md](DEPLOYMENT.md). |
| Native transaction signing, voucher, sponsor quote and submission | Implemented and tested. FaucetSponsor registration verified on Atlantic. | Public wire-format fixture, local API integration tests, and a finalized public registration. [Public browser evidence](evidence/atlantic-browser-public-warmup.json) |
| Public FaucetSponsor activation and registration | Implemented, tested, deployed and verified on Atlantic | The public Guide activated a fresh wallet and registered it with 0 PHRS. Backend fixtures cover active funded wallets and competing requests. [Production browser proof](#production-browser-verification) |
| Sponsored playground | Deployed and verified on Atlantic. Local contract and browser checks passed. | Two finalized `runTest()` receipts matched FaucetSponsor settlement. The hosted browser smoke timed out on configuration loading. [Playground checks](#playground-checks) |
| Scroll story and action navigation | Implemented and tested locally | Desktop motion, fallback stills, focus, drag and keyboard navigation checked in Chromium. |
| Guide, Explore gallery, and receipt details | Implemented and tested | Chromium coverage includes keyboard navigation, reduced motion, mobile layout, and pending and failed receipts. |
| MongoDB persistence | Implemented and verified on Atlas | Sign-in, session durability, topology validation, and multi-client reads. |
| Sponsor console and indexer | Implemented and verified on Vercel | The owner console read finalized registry and policy values and the cron route processed a batch. Historical settlement, canonical ordering, and recovery tested with fixtures. The dashboard shows the historical index cursor. |
| WelcomeSponsor pilot and native policy receipts | Pending funded pilot | Atlantic returned `TX_SPONSOR_BELOW_WATER_LEVEL` with 0.001 PHRS locked. The assigned-wallet comparison verified a direct policy denial and FaucetSponsor's revert and control. [Admission evidence](evidence/atlantic-custom-admission.json) · [Assigned wallet evidence](evidence/atlantic-assigned-comparison.json) |
| Vercel public onboarding deployment | Production frontend and API verified | The Atlas-backed demo confirmed a fresh wallet's public activation and native registration. [Production checks](#production-browser-verification) |

The initial 0.01 PHRS grant funded ordinary contract deployment and setup. The three deployment transactions consumed 0.002502432 PHRS and the four configuration transactions consumed 0.000217932 PHRS. The 0.001 PHRS trial deposit finalized later. [Deployment evidence](evidence/atlantic-deployments.json) · [Trial deposit](evidence/atlantic-custom-admission.json)
