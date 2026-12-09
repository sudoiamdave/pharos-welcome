# Test report

## Executed checks

| Command | Result |
| --- | --- |
| `forge test` | 16 passed, including 256 fuzz runs. |
| `forge coverage --report summary --no-match-coverage '^test/'` | 89.31% contract line coverage, 86.39% statements, 91.67% functions, 55.88% branches. |
| `npm run test:coverage` | 57 passed. The SDK and server modules reached 87.38% lines, 84.13% statements, 91.26% functions, and 81.02% branches. |
| `npm run test:e2e` | 14 Chromium tests passed. |
| `npm run typecheck` and `npm run build` | Passed. |
| `npm run db:init` | Connected to Atlas and initialized `pharos_welcome`. Verified indexes across 13 collections. A transaction committed and was visible to a separate client. |
| Production app smoke | `/`, `/demo`, and `/admin` returned HTTP 200. An Atlas-backed wallet session survived a Next.js restart and was revoked by logout. The wallet API read the live Atlantic deployer balance. The owner API returned both enabled onboarding rules at finalized block 34,218,822 before their setup logs were indexed. |
| `npm audit --audit-level=high` | 0 reported vulnerabilities. |
| `forge build && npm run verify:contracts` | Matched all three finalized Atlantic creation inputs and runtime bytecode. The runtime comparison masks compiler-declared immutable locations. The exact creation input independently includes their constructor values. |

The contract tests cover one-time onboarding, badge requirements, caller and action isolation, voucher binding, wallet and global caps, canonical ordering of competing requests, and a local registry-recovery fixture. TypeScript tests use a loopback MongoDB replica set and local RPC fixtures to exercise concurrent reservations, recovery after reconnect, receipt indexing, and fee reconciliation. Chromium exercises both activation paths with RPC fixtures, pending and confirmed receipt states, disconnection, the network switch, the gallery fallback, and owner policy review. A production-browser check rendered the WebGL gallery and verified the guide at 320 px. Public Atlantic fixtures validate the native envelope's signing digest, transaction hash, and sender.

An earlier coverage run timed out in the pending-queue fixture while the build checks were running. The isolated fixture and two subsequent full coverage runs passed. One Atlas smoke run also timed out. The repeated smoke completed sign-in, dashboard loading, and logout against Atlas.

## Feature status

| Feature | Status | Evidence |
| --- | --- | --- |
| Sponsor policy, onboarding action, boundary fixture | Implemented, tested, deployed and source-verified | Finalized deployment receipts and explorer records in [DEPLOYMENT.md](DEPLOYMENT.md). |
| Native transaction signing, voucher, sponsor quote and submission | Implemented and tested | Public wire-format fixture and local API integration tests. The project vault is unfunded. |
| Fresh wallet and preactivated zero-PHRS flows | Implemented and tested locally | Both Chromium journeys use fixture RPC evidence. A live app-funded sweep and zero-PHRS signup for this deployment are pending. |
| Guide, Explore gallery, and receipt details | Implemented and tested | Chromium coverage includes keyboard navigation, reduced motion, mobile layout, and pending and failed receipts. |
| MongoDB persistence | Implemented and verified on Atlas | Sign-in, session durability, topology validation, and multi-client reads. |
| Sponsor console and indexer | Implemented and tested | Historical settlement, canonical ordering, external sponsor isolation, ambiguous settlement, and resumption after a worker deadline tested with fixtures. |
| Atlantic pilot, A/B/C boundaries and B control | Pending live verification | The sponsor vault and demo operator each have 0 PHRS. The supplied ZAN endpoint returned HTTP 429 for exhausted credits. |
| Vercel deployment | Configuration prepared | The hosted app and Atlas network access need verification in the intended Vercel account. |

The 0.01 PHRS grant funded ordinary contract deployment and setup. The three deployment transactions consumed 0.002502432 PHRS and the four configuration transactions consumed 0.000217932 PHRS. At finalized block 34,217,946, the owner held 0.007279636 PHRS, the registry cap was 1 gwei, and the vault was empty. The deposit, zero-PHRS pilot, and required campaign receipts remain outstanding. [Finalized block](https://atlantic.pharosscan.xyz/block/34217946) · [Deployment evidence](evidence/atlantic-deployments.json)
