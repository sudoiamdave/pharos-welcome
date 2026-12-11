import { expect, test } from "@playwright/test";

const clip = /a39216fc-13cf-4ce3-baf8-d9bdbfd5f955\.mp4$/;
const heroStill = /8a9e6889-76aa-4688-81b5-4452d9afa4ad.*w=\d{4}/;
const storyStill = /a3e2027b-0bcb-455d-bef4-6c0c6d722cb1.*w=\d{4}/;

test("phones and reduced-motion desktops use stills without fetching the orbit", async ({ browser, baseURL }) => {
  for (const [viewport, reducedMotion] of [
    [{ width: 390, height: 844 }, "no-preference"],
    [{ width: 1440, height: 900 }, "reduce"],
  ] as const) {
    const page = await browser.newPage({ baseURL, viewport, reducedMotion });
    const motionRequests: string[] = [];
    await page.route(clip, (route) => {
      motionRequests.push(route.request().url());
      return route.abort();
    });
    try {
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await expect(page.locator("[data-scene-state]")).toHaveAttribute("data-scene-state", "disabled");
      await expect(page.locator("img[data-welcome-still='hero']")).toHaveAttribute("src", heroStill);
      await expect(page.locator("img[data-welcome-still='story']")).toHaveAttribute("src", storyStill);
      expect(motionRequests).toEqual([]);
    } finally {
      await page.close();
    }
  }
});

test("the desktop landing stays usable when the scene sources fail", async ({ page }) => {
  await page.route("https://cdn.jsdelivr.net/npm/mp4box@0.5.2/**", (route) => route.abort());
  await page.route(clip, (route) => route.abort());
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("[data-scene-state]")).toHaveAttribute("data-scene-state", "fallback");
  await expect(page.locator("img[data-welcome-still='hero']")).toHaveAttribute("src", heroStill);
  await expect(page.locator("img[data-welcome-still='story']")).toHaveAttribute("src", storyStill);
  await expect(page.getByRole("button", { name: "Connect wallet", exact: true }).first()).toBeVisible();
});
