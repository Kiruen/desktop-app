import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import { installDesktopFixture } from "./desktop-fixture";

test("renders real vision OCR on an image-only PDF with the public network blocked", async ({ page }) => {
  test.skip(!process.env.OLLAMA_TEST_URL, "Requires a local vision model");
  test.setTimeout(110_000);
  const fixture = await installDesktopFixture(page, {
    pdfPath: resolve("tests/fixtures/vision-ocr.pdf"),
    live: true,
    storyteller: true,
  });

  try {
    await page.addInitScript(() => {
      localStorage.setItem("background-ocr-options", JSON.stringify({
        state: { enabled: true, engine: "llm", delay: 250 },
        version: 0,
      }));
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Import Books", exact: true }).click();
    await expect.poll(() => fixture.books().length).toBe(1);
    const name = String(fixture.books()[0].title);
    await page.getByText(name, { exact: true }).filter({ visible: true }).first().click();

    await expect.poll(async () => {
      const lines = await Promise.all(page.frames().map(frame =>
        frame.locator("text[data-ocr-line]").allTextContents()
      ));
      return lines.flat().join(" ");
    }, { timeout: 90_000 }).toMatch(/READING\s*126/i);
  } finally {
    fixture.dispose();
  }
});
