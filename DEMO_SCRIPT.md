# Judge demonstration

Open Pharos Welcome and select **Demo** in the header. **First actions** opens shortcuts for each step. In **Campaign warmup**, signing in with your wallet opens the public registration flow. **Test contract** appears when the companion contract is configured. [Pharos Welcome](https://pharos-welcome.vercel.app) · [Demo](https://pharos-welcome.vercel.app/demo) · [Companion setup](DEPLOYMENT.md#deploy-the-playground-companion)

| Step | What to do | What to verify |
| --- | --- | --- |
| Connect | In the Guide, create a browser test wallet or unlock an encrypted Ethereum JSON keystore for Atlantic. If you connected a wallet extension to check its balance, choose **Use a signing wallet** in Register. | The Guide shows **Connected** and identifies the type of wallet. |
| Prepare | If your wallet is fresh, select **Request activation**. After the grant confirms, select **Sign activation transfer** to return the unused PHRS. An already-active wallet goes straight to registration. | After the return, a fresh wallet is active with 0 PHRS. Already-active wallets can proceed at their current balance. |
| Register | Select **Sign and register**. Open **View registration receipt** to follow the pending transaction. | The app shows the submitted hash and waits for a finalized receipt. Reconnect the same wallet to recover its pending record. |
| Test contract | After registration confirms, select **Sign and run test** to call `runTest()`. Use **View test receipt** to follow the transaction. | The counter increases only after a successful test. After **3 of 3 successful tests**, the Guide disables the action. |
| Verify | Open the registration and test receipts in Atlantic Explorer. | Each successful native `0x53` receipt identifies your wallet and the expected `Registered` or `TestRun` event. Check the Guide for the reconciled FaucetSponsor fee. |

FaucetSponsor covers one registration per eligible wallet. After confirmation, the Guide shows **0 of 1 registrations** under **Registrations remaining**. An already-registered wallet can start at **Test contract**. If the operator's available PHRS for new grants runs out, use an already-active wallet.

In the private WelcomeSponsor demo, enter your invite when prompted. Eligible wallets can also claim a welcome badge once the WelcomeSponsor vault is funded.

Use **Explore** to visit the four guide stops in the room. **View step** returns you to the controls for that stage.

As the sponsor owner, open `/admin` and sign in with your Atlantic wallet. View WelcomeSponsor wallet usage, vault and verified charges. The finalized block and index position show how far the spending history has caught up. Select **Check transaction status** to recheck a delayed policy receipt.

The earlier public browser run verified the grant, return, and finalized registration. The wallet held 0 PHRS across registration and FaucetSponsor paid 0.000082473 PHRS. [Activation grant](https://atlantic.pharosscan.xyz/tx/0xe58f82a9b870a263e60fc017936ef79da64bf7a84313cce2d37d4cd0c6fb80d2) · [Balance return](https://atlantic.pharosscan.xyz/tx/0x625d84f2263a27832e54dc09cdc36cf2ede3b38960b3f8183365cb2f76e64889) · [Registration receipt](https://atlantic.pharosscan.xyz/tx/0xaf29c6aa1879d3aefbc8ebf39dc32113b8a1d37896d837851bca701982a37ad2) · [Fee evidence](evidence/atlantic-browser-public-warmup.json)

The same registered wallet held 0 PHRS for two direct `runTest()` calls. FaucetSponsor paid both fees, and the wallet's test count rose from 0 to 2. [First test](https://atlantic.pharosscan.xyz/tx/0x268ef800b014531c5b9695b2a5c9950698888b84073eb4021126f29e23e03f9d) · [Second test](https://atlantic.pharosscan.xyz/tx/0x67fa895a749bafdc5561264e99b1399395cd9b79be5b191ed589bb484bfc48b5) · [Fee evidence](evidence/atlantic-playground.json)

The funded WelcomeSponsor pilot still needs its native policy receipts. [Deployment guide](DEPLOYMENT.md)
