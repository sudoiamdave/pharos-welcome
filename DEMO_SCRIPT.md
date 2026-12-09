# Judge demonstration

Open `/demo` on the configured instance and use your one-time invitation. Start with the balance and activation information on screen. The main action is to register with the sponsor paying the network fee.

| Step | What to do | What to verify |
| --- | --- | --- |
| Connect | In Guide, create a test wallet or unlock the saved keyfile for your preactivated wallet. | The app displays your own address, Atlantic Testnet, and a 0 PHRS starting balance. |
| Prepare | Enter the invite when prompted. For a fresh wallet, wait for the app-funded grant and approve the balance return. A preactivated wallet goes straight to the allowance check. | The address remains active and the ordinary balance returns to zero. |
| Register | Review the sponsored action and sign. Open **Transaction details** to track it while it is pending. | The app shows the submitted hash and waits for a finalized receipt. If you reconnect the same wallet, the pending record is available in the guide. |
| Verify | Open the receipt in Atlantic Explorer and check the remaining allowance. | The sender is your wallet, the transaction type is `0x53`, and the receipt shows approval and registration. Your balance is still 0 PHRS. The sponsor paid the fee when attribution is verified. |

Use **Explore** to visit the four guide stops in the room. **View step** returns you to the controls for that stage. After registration, claim the welcome badge as a second sponsored action when your wallet is eligible.

As the sponsor owner, open `/admin` and sign in with your Atlantic wallet. View the receipt, wallet usage, vault and verified charge. The settlement index can lag transaction inclusion. Its finalized block and index position show when the spending figures have caught up.

For judges reproducing the full boundary evidence, follow [DEPLOYMENT.md](DEPLOYMENT.md). [Atlantic Explorer](https://atlantic.pharosscan.xyz)
