# Judge demonstration

Open Pharos Welcome and select **Demo** in the header. **First actions** opens shortcuts for each step. In **Campaign warmup**, signing in with your wallet opens the public registration flow. [Pharos Welcome](https://pharos-welcome.vercel.app) · [Demo](https://pharos-welcome.vercel.app/demo)

| Step | What to do | What to verify |
| --- | --- | --- |
| Connect | Create an Atlantic test wallet or unlock a testnet keyfile in the Guide. | The app displays your address, network, PHRS balance, and activation status. |
| Prepare | If your wallet is fresh, select **Request activation**. After the grant confirms, select **Sign activation transfer** to return the unused PHRS. An already-active wallet goes straight to registration. | After the return, a fresh wallet is active with 0 PHRS. Already-active wallets can proceed at their current balance. |
| Register | Select **Sign and register**. Open **View registration receipt** to follow the pending transaction. | The app shows the submitted hash and waits for a finalized receipt. Reconnect the same wallet to recover its pending record. |
| Verify | Open the receipt in Atlantic Explorer and check the remaining allowance. | The sender is your wallet, the transaction type is `0x53`, and the receipt shows approval and registration. Check the Guide for the reconciled fee payer. |

FaucetSponsor covers one registration per eligible wallet. After confirmation, the Guide shows **0 of 1 registrations** under **Registrations remaining**. If the operator's available PHRS for new grants runs out, use an already-active wallet.

In the private WelcomeSponsor demo, enter your invite when prompted. Eligible wallets can also claim a welcome badge once the WelcomeSponsor vault is funded.

Use **Explore** to visit the four guide stops in the room. **View step** returns you to the controls for that stage.

As the sponsor owner, open `/admin` and sign in with your Atlantic wallet. View WelcomeSponsor wallet usage, vault and verified charges. The finalized block and index position show how far the spending history has caught up. Select **Check transaction status** to recheck a delayed policy receipt.

Follow the earlier invite-only browser run from the grant through the return to finalized registration. The wallet held 0 PHRS across registration and FaucetSponsor paid 0.000082473 PHRS. [Activation grant](https://atlantic.pharosscan.xyz/tx/0x41762cd490650c8c50c4948e2e0faac79e28f5ea3ba16335a75756967d83b410) · [Balance return](https://atlantic.pharosscan.xyz/tx/0xf01d9f303cc1b80554fc04627ece89db5a2f0b7da31e8439900e70db04e4aacb) · [Registration receipt](https://atlantic.pharosscan.xyz/tx/0xa342367d6173948ce65eb9713fe8184dfdee2e1251f8bf0ff4b975b57509c0bb) · [Fee evidence](evidence/atlantic-browser-warmup.json)

The funded WelcomeSponsor pilot still needs its native policy receipts. [Deployment guide](DEPLOYMENT.md)
