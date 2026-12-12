import { expect, test } from "@playwright/test";

test("the landing menu moves to the onboarding story and restores focus on Escape", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/", { waitUntil: "domcontentloaded" });

  const menu = page.getByRole("button", { name: "Open menu" });
  await menu.click();
  const dialog = page.getByRole("dialog", { name: "Site menu" });
  await expect(dialog.getByRole("link", { name: "How it works" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(menu).toBeFocused();

  await menu.click();
  await dialog.getByRole("link", { name: "How it works" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/#how-it-works$/);
  await expect(page.getByRole("heading", { name: "Activate once." })).toBeInViewport();
  await expect(page.getByRole("heading", { name: "Activate once." })).toBeFocused();
});

test("the mobile landing keeps the stage still and opens the available Guide step", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const videos: string[] = [];
  page.on("request", (request) => { if (request.url().endsWith(".mp4")) videos.push(request.url()); });
  await page.goto("/", { waitUntil: "domcontentloaded" });

  await expect(page.getByRole("heading", { name: "Pharos Welcome", exact: true })).toBeVisible();
  await expect(page.getByText("Get started on Pharos without needing gas tokens.", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Start onboarding", exact: true })).toBeInViewport();
  await expect(page.locator("main canvas")).toBeHidden();
  expect(videos).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.getByRole("button", { name: "Next section" }).click();
  await expect(page.getByRole("heading", { name: "Activate once." })).toBeInViewport();
  await page.getByRole("link", { name: "Prepare on Atlantic" }).click();
  await expect(page).toHaveURL(/\/demo#guide-current$/);
  await expect(page.getByRole("heading", { name: "Connect a signing wallet", exact: true })).toBeFocused();
});

test("the action track pages forward with keyboard controls", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/#onboarding", { waitUntil: "domcontentloaded" });

  const next = page.getByRole("button", { name: "Next actions" });
  const previous = page.getByRole("button", { name: "Previous actions" });
  await expect(previous).toBeDisabled();
  await next.focus();
  await page.keyboard.press("Enter");
  await expect(previous).toBeEnabled();
  await expect(page.getByRole("link", { name: "Prepare on Atlantic" })).toBeInViewport();

  const track = page.locator("#welcome-actions");
  const start = await track.evaluate((node) => node.scrollLeft);
  const bounds = (await track.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width * .76, bounds.y + bounds.height * .4);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * .30, bounds.y + bounds.height * .4, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => track.evaluate((node) => node.scrollLeft)).toBeGreaterThan(start);
  await expect(page).toHaveURL(/#onboarding$/);
});
