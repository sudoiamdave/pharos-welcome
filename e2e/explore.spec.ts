import { expect, test } from "@playwright/test";

test("the gallery keeps its controls when WebGL is unavailable", async ({ page }) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      value(this: HTMLCanvasElement, type: string, options?: CanvasRenderingContext2DSettings) {
        if (type.startsWith("webgl")) return null;
        return Reflect.apply(getContext, this, [type, options]);
      },
    });
  });

  await page.goto("/demo");
  await page.getByRole("tab", { name: "Explore" }).click();

  const gallery = page.getByRole("region", { name: "Atlantic passage" });
  const view = gallery.getByRole("group", { name: "Gallery view" });
  const next = gallery.getByRole("button", { name: "Next stop" });
  await expect(gallery.getByRole("img", { name: /Atlantic swell/ })).toBeVisible();

  await next.focus();
  await page.keyboard.press("ArrowRight");
  await expect(gallery.getByRole("heading", { name: "Connect" })).toBeVisible();

  await view.focus();
  await page.keyboard.press("ArrowRight");
  await expect(gallery.getByRole("heading", { name: "Prepare" })).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(gallery.getByRole("heading", { name: "Connect" })).toBeVisible();

  await next.click();
  await expect(gallery.getByRole("heading", { name: "Prepare" })).toBeVisible();
});

test("reduced motion shows the poster and can return to the available Guide step", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/demo");
  await page.getByRole("tab", { name: "Explore" }).click();

  const gallery = page.getByRole("region", { name: "Atlantic passage" });
  await expect(gallery.getByRole("img", { name: /Atlantic swell/ })).toBeVisible();
  await expect(gallery.locator("canvas")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await gallery.getByRole("button", { name: "Previous stop" }).click();
  await expect(gallery.getByRole("heading", { name: "Verify" })).toBeVisible();
  await gallery.getByRole("button", { name: "Continue in Guide" }).click();

  await expect(page.getByRole("tab", { name: "Guide" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { name: "Connect a signing wallet", exact: true })).toBeFocused();
});
