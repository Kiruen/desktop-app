import { devices, expect, test } from "@playwright/test";
import { installDesktopFixture } from "./desktop-fixture";
import { makePdf, pdfTitle, secondPage } from "./pdf-fixture";

test.use({
  ...devices["Pixel 7"],
  locale: "en-US",
});

for (const viewport of [{ width: 360, height: 800 }, { width: 800, height: 360 }]) {
  test(`touch library, settings and PDF navigation at ${viewport.width}×${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const native = await installDesktopFixture(page);
    try {
      await page.goto("/");
      const navigation = page.getByRole("button", { name: "Library", expanded: false });
      await navigation.tap();
      await page.getByRole("button", { name: "Settings", exact: true }).tap();
      const settings = page.getByRole("dialog");
      await expect(settings).toBeVisible();
      const dialogBox = await settings.boundingBox();
      expect(dialogBox!.width).toBeCloseTo(viewport.width, -1);
      await settings.getByRole("button", { name: "OCR", exact: true }).tap();
      await expect(settings.getByRole("button", { name: "OCR", exact: true })).toHaveAttribute("aria-pressed", "true");
      await settings.getByRole("button", { name: "Close", exact: true }).tap();
      await expect(navigation).toBeVisible();
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Import Books", exact: true }).tap();
      await (await chooser).setFiles({ name: "sample.PDF", mimeType: "application/pdf", buffer: makePdf() });
      await page.getByText(pdfTitle, { exact: true }).filter({ visible: true }).first().tap();
      await page.getByRole("button", { name: "Next PDF page" }).tap();
      await expect.poll(async () => {
        for (const frame of page.frames()) {
          const text = await frame.locator(".textLayer").first().textContent({ timeout: 200 }).catch(() => "");
          if (text?.includes(secondPage)) return true;
        }
        return false;
      }).toBe(true);
      await expect(page.getByRole("button", { name: "Previous PDF page" })).toBeInViewport();
      await page.locator("[data-tab-bar]").getByRole("button", { name: "Library" }).tap();
      await expect(page.getByRole("button", { name: "Import Books", exact: true })).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    } finally {
      native.dispose();
    }
  });
}
