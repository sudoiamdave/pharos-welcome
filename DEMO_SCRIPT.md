# Judge demonstration

Open [Pharos Welcome](https://pharos-welcome.vercel.app) and select **Demo** in the header. **First actions** opens the shortcuts for each step. The Guide shows the wallet's balance and activation status. Use your one-time invite to register a wallet with a sponsored fee.

| Step | What to do | What to verify |
| --- | --- | --- |
| Connect | In Guide, create a test wallet or unlock a testnet keyfile for a fresh or preactivated wallet. | The app displays your own address, Atlantic Testnet, and a 0 PHRS starting balance. |
| Prepare | Enter the invite when prompted. For a fresh wallet, wait for the app-funded grant and approve the balance return. A preactivated wallet goes straight to the allowance check. | The address remains active and the ordinary balance returns to zero. |
| Register | Select **Sign and register**. Open **View registration receipt** to follow the pending transaction. | The app shows the submitted hash and waits for a finalized receipt. Reconnect the same wallet to recover its pending record. |
| Verify | Open the receipt in Atlantic Explorer and check the remaining allowance. | The sender is your wallet, the transaction type is `0x53`, and the receipt shows approval and registration. Your balance is still 0 PHRS. The sponsor paid the fee when attribution is verified. |

In **Campaign warmup**, FaucetSponsor covers one registration. After confirmation the Guide shows **0 of 1 registrations** under **Registrations remaining**. A funded WelcomeSponsor deployment also supports the welcome badge for eligible wallets.

Use **Explore** to visit the four guide stops in the room. **View step** returns you to the controls for that stage.

As the sponsor owner, open `/admin` and sign in with your Atlantic wallet. View WelcomeSponsor wallet usage, vault and verified charges. The finalized block and index position show how far the spending history has caught up. Select **Check transaction status** to recheck a delayed policy receipt.

Follow the production browser run from the grant through the balance return to the finalized registration. The wallet held 0 PHRS across registration and FaucetSponsor paid 0.000082473 PHRS. [Activation grant](https://atlantic.pharosscan.xyz/tx/0x41762cd490650c8c50c4948e2e0faac79e28f5ea3ba16335a75756967d83b410) · [Balance return](https://atlantic.pharosscan.xyz/tx/0xf01d9f303cc1b80554fc04627ece89db5a2f0b7da31e8439900e70db04e4aacb) · [Registration receipt](https://atlantic.pharosscan.xyz/tx/0xa342367d6173948ce65eb9713fe8184dfdee2e1251f8bf0ff4b975b57509c0bb) · [Fee evidence](evidence/atlantic-browser-warmup.json)

The live WelcomeSponsor pilot and custom policy boundary evidence are pending. [Deployment guide](DEPLOYMENT.md)
