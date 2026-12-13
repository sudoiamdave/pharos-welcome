# Judge demonstration

Open **Start onboarding** on Pharos Welcome. The Guide shows the next action for your wallet and advances after it reads the confirmed state from Atlantic. [Pharos Welcome](https://pharos-welcome.vercel.app) · [Demo](https://pharos-welcome.vercel.app/demo)

| Step | What to do | What to verify |
| --- | --- | --- |
| Wallet | Select **Create test wallet** and choose a password for the encrypted backup. The Guide connects the newly generated wallet automatically. Use **Other wallet options** to unlock your own previous backup, or choose **Import account key** to paste the testnet key for an extension address that cannot raw-sign. | The Guide advances to **Join sponsorship**. **Wallet details** shows the address, network, and balance. |
| Join sponsorship | For a fresh wallet, select **Request activation**, then **Sign activation transfer** to return the unused PHRS. Select **Sign and register** to add the wallet to the app’s on-chain registry. | After activation and return, a fresh wallet has 0 PHRS. The Guide waits for registration to confirm before offering the test. Already-active wallets go straight to registration. |
| Run a test | Select **Sign and run test**. | The pending test opens the **Receipt** step. The on-chain counter increases after a successful `runTest()`. |
| Receipt | Check the status, fee payer, and remaining tests. Use **View test receipt** to open the Atlantic Explorer link. | The successful native `0x53` receipt identifies the wallet and its `TestRun` event. The Guide shows the reconciled FaucetSponsor fee when verified. |

FaucetSponsor can cover one registration and up to three successful test calls per eligible wallet. A finished test offers another run while allowance remains. Open **Wallet activity** to find the registration receipt or retry the wallet’s status check. Use **Verified example** to inspect a previously confirmed registration.

In the private WelcomeSponsor demo, enter your invite when prompted. Eligible wallets can also claim a welcome badge once the WelcomeSponsor vault is funded.

Use **Explore** to visit the stops in the room. **Continue in Guide** returns you to your wallet’s current action.

As the sponsor owner, open `/admin` and sign in with your Atlantic wallet. View WelcomeSponsor wallet usage, vault and verified charges. The finalized block and index position show how far the spending history has caught up. Select **Check transaction status** to recheck a delayed policy receipt.

The earlier public browser run verified the grant, return, and finalized registration. The wallet held 0 PHRS across registration and FaucetSponsor paid 0.000082473 PHRS. [Activation grant](https://atlantic.pharosscan.xyz/tx/0xe58f82a9b870a263e60fc017936ef79da64bf7a84313cce2d37d4cd0c6fb80d2) · [Balance return](https://atlantic.pharosscan.xyz/tx/0x625d84f2263a27832e54dc09cdc36cf2ede3b38960b3f8183365cb2f76e64889) · [Registration receipt](https://atlantic.pharosscan.xyz/tx/0xaf29c6aa1879d3aefbc8ebf39dc32113b8a1d37896d837851bca701982a37ad2) · [Fee evidence](evidence/atlantic-browser-public-warmup.json)

The same registered wallet held 0 PHRS for two direct `runTest()` calls. FaucetSponsor paid both fees, and the wallet's test count rose from 0 to 2. [First test](https://atlantic.pharosscan.xyz/tx/0x268ef800b014531c5b9695b2a5c9950698888b84073eb4021126f29e23e03f9d) · [Second test](https://atlantic.pharosscan.xyz/tx/0x67fa895a749bafdc5561264e99b1399395cd9b79be5b191ed589bb484bfc48b5) · [Fee evidence](evidence/atlantic-playground.json)

The funded WelcomeSponsor pilot still needs its native policy receipts. [Deployment guide](DEPLOYMENT.md)
