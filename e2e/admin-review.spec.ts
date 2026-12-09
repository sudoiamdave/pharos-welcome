import { expect, test } from "@playwright/test";
import { numberToHex } from "viem";
import type { AdminData, AppConfig } from "../src/lib/model";
import { ATLANTIC_CHAIN_ID, ATLANTIC_EXPLORER, ATLANTIC_RPC, SPONSOR_REGISTRY } from "../src/lib/network";

const owner = "0x1000000000000000000000000000000000000001";
const sponsor = "0x2000000000000000000000000000000000000002";
const data: AdminData = {
  owner, sponsor, finalizedBlock: "23", indexedBlock: "21", lockedWei: "2000000000000000000",
  feeCapWei: "1000000000", globalBudgetWei: "1000000000000000000", allocatedWei: "0",
  demoBudgetWei: "100000000000000000", demoAllocatedWei: "0", paused: false, approvedCount: 0,
  confirmedSucceeded: 0, confirmedFailed: 0, senderPaidFailed: 0, onboardedWallets: 0,
  verifiedSpendWei: "0", unresolvedCount: 0, wallets: [], history: [], spending: [], rules: [],
};
const config: AppConfig = {
  configured: true, chainId: ATLANTIC_CHAIN_ID, rpcUrl: ATLANTIC_RPC, explorerUrl: ATLANTIC_EXPLORER,
  registry: SPONSOR_REGISTRY, sponsor, onboarding: null,
};

test("a sponsor owner reviews current and proposed policy before the wallet request", async ({ page }) => {
  await page.addInitScript(({ address, chainId }) => {
    window.sessionStorage.setItem("policyTransportAttempts", "0");
    Object.defineProperty(window, "ethereum", { value: {
      request: async ({ method }: { method: string }) => {
        if (method === "eth_accounts" || method === "eth_requestAccounts") return [address];
        if (method === "eth_chainId") return chainId;
        if (method === "personal_sign") return `0x${"a".repeat(130)}`;
        if (method === "eth_sendTransaction") {
          const count = Number(window.sessionStorage.getItem("policyTransportAttempts"));
          window.sessionStorage.setItem("policyTransportAttempts", String(count + 1));
          throw Object.assign(new Error("Declined in test"), { code: 4001 });
        }
        throw new Error("Unsupported browser test method");
      },
    } });
  }, { address: owner, chainId: numberToHex(ATLANTIC_CHAIN_ID) });
  await page.route("**/api/config", (route) => route.fulfill({ json: config }));
  await page.route("**/api/admin", (route) => route.fulfill({ json: data }));
  await page.route("**/api/auth/challenge", (route) => route.fulfill({ json: { message: "Owner browser test" } }));
  await page.route("**/api/auth/session", (route) => route.fulfill({ json: { address: owner } }));
  await page.goto("/admin");
  await page.getByRole("button", { name: "Connect owner wallet" }).click();
  const pause = page.getByRole("button", { name: "Pause sponsor", exact: true });
  await pause.click();
  const review = page.getByRole("dialog", { name: "Review policy change" });
  await expect(review.getByText("Enabled", { exact: true })).toBeVisible({ timeout: 4_000 });
  await expect(review.getByText("Paused", { exact: true })).toBeVisible();
  const attempts = () => page.evaluate(() => sessionStorage.getItem("policyTransportAttempts"));
  expect(await attempts()).toBe("0");
  await review.getByRole("button", { name: "Cancel" }).click();
  await expect(pause).toBeFocused();
  expect(await attempts()).toBe("0");
  await pause.click();
  await review.getByRole("button", { name: "Confirm in wallet" }).click();
  await expect.poll(attempts).toBe("1");
});
