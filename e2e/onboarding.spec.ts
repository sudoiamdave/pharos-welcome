import { expect, test } from "@playwright/test";

test("onboarding opens an accessible wallet menu and returns focus after dismissal", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Get started on Pharos without needing gas tokens." })).toBeVisible();
  const connect = page.getByRole("button", { name: "Connect wallet", exact: true }).first();
  await connect.click();
  const walletMenu = page.getByRole("dialog", { name: "Connect your wallet" });
  await expect(walletMenu.getByRole("button", { name: /Create testnet wallet/ })).toBeVisible();
  await expect(walletMenu.getByRole("button", { name: /Connect encrypted keyfile/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(walletMenu).toBeHidden();
  await expect(connect).toBeFocused();
});

test("the judge guide leads to live onboarding and the admin route gates owner controls", async ({ page }) => {
  await page.goto("/demo");
  await expect(page.getByRole("heading", { name: "Run the live onboarding demo" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your walkthrough" })).toBeVisible();
  await expect(page.getByText("Verify the result", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Sponsor console" }).click();
  await expect(page.getByRole("heading", { name: "Sponsor console" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect owner wallet" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sponsorship policies" })).toBeHidden();
});

test("the main experience fits narrow screens", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("the real broadcast route requires a wallet session", async ({ request, baseURL }) => {
  const response = await request.post("/api/sponsor/broadcast", {
    headers: { origin: baseURL! },
    data: { raw: "0x53" },
  });
  expect(response.status()).toBe(401);
});
