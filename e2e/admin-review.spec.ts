import { expect, test, type Page } from "@playwright/test";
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

async function connectOwner(page: Page, options: { hash?: string; rpcUrl?: string; dashboard?: () => AdminData } = {}) {
  await page.addInitScript(({ address, chainId, hash }) => {
    window.sessionStorage.setItem("policyTransportAttempts", "0");
    Object.defineProperty(window, "ethereum", { value: {
      request: async ({ method }: { method: string }) => {
        if (method === "eth_accounts" || method === "eth_requestAccounts") return [address];
        if (method === "eth_chainId") return chainId;
        if (method === "personal_sign") return `0x${"a".repeat(130)}`;
        if (method === "eth_sendTransaction") {
          const count = Number(window.sessionStorage.getItem("policyTransportAttempts"));
          window.sessionStorage.setItem("policyTransportAttempts", String(count + 1));
          if (hash) return hash;
          throw Object.assign(new Error("Declined in test"), { code: 4001 });
        }
        throw new Error("Unsupported browser test method");
      },
    } });
  }, { address: owner, chainId: numberToHex(ATLANTIC_CHAIN_ID), hash: options.hash });
  await page.route("**/api/config", (route) => route.fulfill({ json: { ...config, rpcUrl: options.rpcUrl ?? config.rpcUrl } }));
  await page.route("**/api/admin", (route) => route.fulfill({ json: options.dashboard?.() ?? data }));
  await page.route("**/api/auth/challenge", (route) => route.fulfill({ json: { message: "Owner browser test" } }));
  await page.route("**/api/auth/session", (route) => route.fulfill({ json: { address: owner } }));
  await page.goto("/admin");
  await page.getByRole("button", { name: "Connect owner wallet" }).click();
}

test("a sponsor owner reviews current and proposed policy before the wallet request", async ({ page }) => {
  await connectOwner(page);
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

test("an owner can sign out and return focus to the connection button", async ({ page }) => {
  await page.route("**/api/auth/logout", (route) => route.fulfill({ json: { ended: true } }));
  await connectOwner(page);
  await expect(page.getByRole("heading", { name: "Sponsorship policies" })).toBeVisible();
  const signOut = page.getByRole("button", { name: "Sign out" });
  await expect(signOut).toBeVisible({ timeout: 3_000 });

  const logout = page.waitForRequest("**/api/auth/logout");
  await signOut.click();
  expect((await logout).method()).toBe("POST");
  await expect(page.getByRole("heading", { name: "Sponsorship policies" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Connect owner wallet" })).toBeFocused();
});

test("a delayed admin refresh cannot replace newer dashboard data", async ({ page }) => {
  await connectOwner(page);
  const refresh = page.getByRole("button", { name: "Refresh data" });
  await expect(refresh).toBeVisible();

  let sendOlder!: () => void;
  const older = new Promise<void>((resolve) => { sendOlder = resolve; });
  let reads = 0;
  await page.route("**/api/admin", async (route) => {
    const first = ++reads === 1;
    if (first) await older;
    await route.fulfill({ json: { ...data, finalizedBlock: first ? "41" : "42" } });
  });

  await refresh.click();
  await expect.poll(() => reads).toBe(1);
  await refresh.click();
  await expect(page.getByText("42", { exact: true })).toBeVisible();
  const olderResponse = page.waitForResponse(async (response) =>
    new URL(response.url()).pathname === "/api/admin" && (await response.json()).finalizedBlock === "41");
  sendOlder();
  await olderResponse;
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.getByText("42", { exact: true })).toBeVisible({ timeout: 3_000 });
});

test("a delayed owner transaction can be checked without submitting it again", async ({ page, baseURL }) => {
  const hash = `0x${"a".repeat(64)}`;
  let mined = false;
  let receiptReads = 0;
  await page.clock.install();
  await page.route("**/test-atlantic-rpc", async (route) => {
    const { method, id, params } = route.request().postDataJSON();
    let result = null;
    if (method === "eth_getTransactionReceipt") {
      expect(params).toEqual([hash]);
      receiptReads++;
      if (mined) result = {
        transactionHash: hash, status: "0x1", blockNumber: "0x18", blockHash: `0x${"b".repeat(64)}`,
        transactionIndex: "0x0", gasUsed: "0x5208", effectiveGasPrice: "0x3b9aca00",
        cumulativeGasUsed: "0x5208", from: owner, to: sponsor, logs: [], type: "0x2",
      };
    } else if (method === "eth_blockNumber") {
      return route.fulfill({ json: { jsonrpc: "2.0", id, result: "0x17" } });
    }
    await route.fulfill({ json: { jsonrpc: "2.0", id, result } });
  });
  await connectOwner(page, { hash, rpcUrl: new URL("/test-atlantic-rpc", baseURL!).href, dashboard: () => ({ ...data, paused: mined }) });
  const pause = page.getByRole("button", { name: "Pause sponsor", exact: true });
  await pause.click();
  await page.getByRole("button", { name: "Confirm in wallet" }).click();
  await expect(page.getByText("Policy transaction pending")).toBeVisible();
  await expect.poll(() => receiptReads).toBeGreaterThan(0);

  await page.clock.fastForward(51_000);
  const check = page.getByRole("button", { name: "Check transaction status" });
  await expect(check).toBeVisible({ timeout: 3_000 });
  await expect(pause).toBeDisabled();
  mined = true;
  await check.click();

  await expect(page.getByText("Policy transaction confirmed")).toBeVisible();
  await expect(page.getByRole("button", { name: "Resume sponsor", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => sessionStorage.getItem("policyTransportAttempts"))).toBe("1");
});
