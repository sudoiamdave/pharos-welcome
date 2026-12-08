# Judge demonstration

Open `/demo` on the configured instance and use your one-time invitation. Start with the balance and activation information on screen. The main action is to register with the sponsor paying the network fee.

| Step | What to do | What to verify |
| --- | --- | --- |
| 1 | Connect a dedicated wallet. Create one in the browser for the fresh path or unlock your preactivated zero-PHRS testnet keystore. | The app displays your own address and Pharos Atlantic. |
| 2 | Check the balance and activation status. | The starting wallet has 0 PHRS. |
| 3 | Redeem your demo invitation. If the wallet is new, wait for the temporary app-funded grant and approve the balance return. | The app displays the activation evidence, the address stays active, and the ordinary balance returns to zero. An already active wallet goes straight to eligibility. |
| 4 | Choose **Register on Pharos** and approve the sponsored transaction. | The activity panel shows the pending hash while waiting for the chain. |
| 5 | Open the confirmed transaction on Atlantic Explorer. | The sender is your wallet, the transaction is type `0x53`, and the receipt shows approval and registration. |
| 6 | Check the balance and remaining allowance. | The native balance is still 0 PHRS and the accepted sponsorship consumes one attempt. Use the remaining slot to claim the welcome badge if desired. |

As the sponsor owner, open `/admin` and sign in with your Atlantic wallet. View the receipt, wallet usage, vault and verified charge. The settlement index can lag transaction inclusion. Its finalized block and index position show when the spending figures have caught up.

For judges reproducing the full boundary evidence, follow [DEPLOYMENT.md](DEPLOYMENT.md). [Atlantic Explorer](https://atlantic.pharosscan.xyz)
