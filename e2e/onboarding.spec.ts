import { expect, test } from "@playwright/test";

test.use({ reducedMotion: "reduce" });

test("onboarding opens an accessible wallet menu and returns focus after dismissal", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Pharos Welcome", exact: true })).toBeVisible();
  await expect(page.getByText("Get started on Pharos without needing gas tokens.", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Start onboarding" }).click();
  const connect = page.getByRole("button", { name: "Other wallet options" });
  await connect.click();
  const walletMenu = page.getByRole("dialog", { name: "Connect your wallet" });
  await expect(walletMenu.getByRole("button", { name: /Create test wallet/ })).toBeVisible();
  await expect(walletMenu.getByRole("button", { name: /Use saved test wallet/ })).toBeVisible();
  await expect(walletMenu.getByRole("button", { name: /Connect browser wallet/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(walletMenu).toBeHidden();
  await expect(connect).toBeFocused();
});

test("the demo opens in Guide with only the wallet step available", async ({ page }) => {
  await page.goto("/demo");
  await expect(page.getByRole("tab", { name: "Guide" })).toHaveAttribute("aria-selected", "true", { timeout: 3_000 });
  await expect(page.getByRole("tabpanel", { name: "Guide" }).locator('[aria-current="step"]')).toHaveText(/Wallet/);
  await expect(page.getByRole("tabpanel", { name: "Explore" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Create test wallet", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign and register" })).toHaveCount(0);
});

test("the demo warns about raw eth_sign and opens the import options", async ({ page }) => {
  await page.goto("/demo");
  const notice = page.getByRole("status", { name: "Wallet signing notice" });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("Most wallets block raw eth_sign");
  await notice.getByRole("button", { name: "Open wallet options" }).click();
  await expect(page.getByRole("dialog", { name: "Connect your wallet" })).toBeVisible();
  await page.getByRole("button", { name: "Close wallet menu" }).click();
  await notice.getByRole("button", { name: "Dismiss wallet signing notice" }).click();
  await expect(notice).toBeHidden();
  await page.reload();
  await expect(page.getByRole("status", { name: "Wallet signing notice" })).toBeHidden();
});

test("the demo exposes the finalized FaucetSponsor registration on a narrow viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto("/demo");
  const proof = page.getByRole("region", { name: "Finalized registration" });
  await expect(proof).toBeHidden();
  await page.getByText("Verified example", { exact: true }).click();
  await expect(proof).toBeVisible({ timeout: 4_000 });
  await expect(proof).toContainText("FaucetSponsor");
  await expect(proof.getByText("Balance before", { exact: true })).toBeVisible();
  await expect(proof.getByText("Balance after", { exact: true })).toBeVisible();
  await expect(proof.getByText("0 PHRS", { exact: true })).toHaveCount(2);
  await expect(proof.getByText("0x53", { exact: true })).toBeVisible();
  await expect(proof.getByText("0.000082473 PHRS", { exact: true })).toBeVisible();
  await expect(proof.getByRole("link", { name: "View Atlantic receipt" })).toHaveAttribute(
    "href", "https://atlantic.pharosscan.xyz/tx/0xa342367d6173948ce65eb9713fe8184dfdee2e1251f8bf0ff4b975b57509c0bb",
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("the admin route gates owner controls", async ({ page }) => {
  await page.goto("/demo");
  await page.getByRole("link", { name: "Sponsor console" }).click();
  await expect(page.getByRole("heading", { name: "Sponsor console" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect owner wallet" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sponsorship policies" })).toBeHidden();
});

test("the home page and Guide fit a 320 pixel viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole("link", { name: "Demo", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Guide" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("the real broadcast route requires a wallet session", async ({ request, baseURL }) => {
  const response = await request.post("/api/sponsor/broadcast", {
    headers: { origin: baseURL! },
    data: { raw: "0x53" },
  });
  expect(response.status()).toBe(401);
});

test("the Guide recovers from a transient deployment configuration failure", async ({ page }) => {
  let available = false;
  await page.route("**/api/config", (route) => available ? route.continue() :
    route.fulfill({ status: 503, json: { error: "Storage is temporarily unavailable" } }));
  await page.goto("/demo");
  await expect(page.getByText("Unable to load the Atlantic deployment.")).toBeVisible();
  available = true;
  await expect(page.getByText("Sponsor setup is incomplete.", { exact: false })).toBeVisible({ timeout: 8_000 });
  await expect(page.getByText("Unable to load the Atlantic deployment.")).toBeHidden();
});
