# Judge demonstration

Open [Pharos Welcome](https://pharos-welcome.vercel.app) and select **Demo** in the header. **First actions** opens the shortcuts for each step. The Guide shows the wallet's balance and activation status. Use your one-time invite to register a wallet with a sponsored fee.

| Step | What to do | What to verify |
| --- | --- | --- |
| Connect | In Guide, create a test wallet or unlock the saved keyfile for your preactivated wallet. | The app displays your own address, Atlantic Testnet, and a 0 PHRS starting balance. |
| Prepare | Enter the invite when prompted. For a fresh wallet, wait for the app-funded grant and approve the balance return. A preactivated wallet goes straight to the allowance check. | The address remains active and the ordinary balance returns to zero. |
| Register | Select **Sign and register**. Open **View registration receipt** to follow the pending transaction. | The app shows the submitted hash and waits for a finalized receipt. Reconnect the same wallet to recover its pending record. |
| Verify | Open the receipt in Atlantic Explorer and check the remaining allowance. | The sender is your wallet, the transaction type is `0x53`, and the receipt shows approval and registration. Your balance is still 0 PHRS. The sponsor paid the fee when attribution is verified. |

In **Campaign warmup**, FaucetSponsor covers one registration. After confirmation the Guide shows **0 of 1 registrations**. A funded WelcomeSponsor deployment also supports the welcome badge for eligible wallets.

Use **Explore** to visit the four guide stops in the room. **View step** returns you to the controls for that stage.

As the sponsor owner, open `/admin` and sign in with your Atlantic wallet. View WelcomeSponsor wallet usage, vault and verified charges. The finalized block and index position show how far the spending history has caught up. Select **Check transaction status** to recheck a delayed policy receipt.

To review a live zero-PHRS registration today, open the FaucetSponsor warmup receipt. The `0x53` transaction targets the deployed onboarding contract, and the evidence records the original sender, balance before and after, application event, and exact fee paid by FaucetSponsor. Follow the deployment guide for the separate WelcomeSponsor pilot and boundary verification. [Warmup receipt](https://atlantic.pharosscan.xyz/tx/0x67ce606277f2dfd9aa7e078cab08d529fe34ed8a8f120f791e4f66b7dae3ba5c) · [Fee evidence](evidence/atlantic-faucet-registration.json) · [Deployment guide](DEPLOYMENT.md)
