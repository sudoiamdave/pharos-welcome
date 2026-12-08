# Test report

## Executed checks

| Command | Result |
| --- | --- |
| `forge test` | 16 passed, including 256 fuzz runs. |
| `forge coverage --report summary --no-match-coverage '^test/'` | 89.31% contract line coverage, 86.39% statements, 91.67% functions, 55.88% branches. |
| `npm run test:coverage` | 36 passed. The counted SDK and server modules reached 87.08% lines, 83.29% statements, 92.39% functions, 81.11% branches. |
| `npm run test:e2e` | 7 Chromium tests passed. |
| `npm run typecheck` and `npm run build` | Passed. |
| Production app smoke | `/`, `/demo`, and `/admin` returned HTTP 200. The wallet API read the deployed Atlantic setup and the deployer’s actual activation and PHRS balance. |
| `npm audit --audit-level=high` | 0 reported vulnerabilities. |
| `forge build && npm run verify:contracts` | Matched all three finalized Atlantic creation inputs and runtime bytecode. The runtime comparison masks compiler-declared immutable locations. The exact creation input independently includes their constructor values. |

The contract tests cover one-time onboarding, badge requirements, caller and action isolation, voucher binding, wallet and global caps, canonical ordering of competing requests, and a local registry-recovery fixture. The TypeScript integration tests exercise real message signatures and raw transaction encoding with a local RPC fixture and SQLite, including finalized receipt indexing and fee reconciliation. Chromium exercises both activation paths, pending-to-confirmed UI behavior, disconnection, the network switch, and the unmocked broadcast route's authentication. Public Atlantic fixtures validate the native envelope's signing digest, transaction hash, and sender.

## Feature status

| Feature | Status | Evidence |
| --- | --- | --- |
| Sponsor policy, onboarding action, boundary fixture | Implemented, tested, deployed and source-verified | Finalized deployment receipts and explorer records in [DEPLOYMENT.md](DEPLOYMENT.md). |
| Native transaction signing, voucher, sponsor quote and submission | Implemented and tested | Public wire-format fixture and local API integration tests. The project vault is unfunded. |
| Fresh wallet and preactivated zero-PHRS flows | Implemented and tested locally | Both Chromium journeys use fixture RPC evidence. A live app-funded sweep and zero-PHRS signup for this deployment are pending. |
| Sponsor console and indexer | Implemented and tested | Historical settlement, canonical ordering, external sponsor isolation and ambiguous settlement tested with fixtures. |
| Atlantic pilot, A/B/C boundaries and B control | Pending live verification | The sponsor vault has 0 PHRS. The supplied ZAN endpoint returned HTTP 429 with a package-credit exhaustion message. |

The 0.01 PHRS grant funded ordinary contract deployment. The three deployment transactions consumed 0.002502432 PHRS. The deployer balance was 0.007497568 PHRS after deployment. The vault deposit, native demonstration and three campaign receipts remain outstanding. [Deployment evidence](evidence/atlantic-deployments.json)
