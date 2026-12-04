import { expect, test } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { installDesktopFixture } from "./desktop-fixture";

function makePdfWithMalformedJbig2(): Buffer {
  // Minimal JBIG2 Symbol Dictionary (type 0) whose truncated arithmetic data triggers JS fallback
  // and hits EOF/IAEX bounds that previously deadlocked pdfjs-dist's worker loop.
  const jb2 = Buffer.from([
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x10,
    0x00, 0x00, 0x02, 0xff, 0xfd, 0xff, 0xfe, 0xfe, 0xfe, 0xff, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x0a,
    0x00, 0x00, 0x00, 0x01, 0x31, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
  ]);

  const objects: Buffer[] = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [4 0 R 6 0 R 8 0 R] /Count 3 >>"),
    Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
    Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 460 650] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>"),
    (() => {
      const s = "BT /F1 15 Tf 35 590 Td (Page one before malformed JBIG2 scan.) Tj ET\n";
      return Buffer.from(`<< /Length ${s.length} >>\nstream\n${s}endstream`);
    })(),
    Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 460 650] /Resources << /Font << /F1 3 0 R >> >> /Contents 7 0 R >>"),
    (() => {
      const s = "BT /F1 15 Tf 35 590 Td (Page two before malformed JBIG2 scan.) Tj ET\n";
      return Buffer.from(`<< /Length ${s.length} >>\nstream\n${s}endstream`);
    })(),
    Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 460 650] /Resources << /XObject << /Im0 10 0 R >> >> /Contents 9 0 R >>"),
    (() => {
      const s = "q 300 0 0 400 80 120 cm /Im0 Do Q\n";
      return Buffer.from(`<< /Length ${s.length} >>\nstream\n${s}endstream`);
    })(),
    Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width 32 /Height 32 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /JBIG2Decode /Length ${jb2.length} >>\nstream\n`,
      ),
      jb2,
      Buffer.from("\nendstream"),
    ]),
  ];

  let pdf = Buffer.from("%PDF-1.4\n");
  const offsets: number[] = [];
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(pdf.length);
    pdf = Buffer.concat([pdf, Buffer.from(`${i + 1} 0 obj\n`), objects[i], Buffer.from("\nendobj\n")]);
  }
  const xref = pdf.length;
  let trailer = `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) trailer += `${String(offset).padStart(10, "0")} 00000 n \n`;
  trailer += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.concat([pdf, Buffer.from(trailer)]);
}

test("malformed JBIG2 background OCR does not freeze Storyteller or navigation", async ({ page }, testInfo) => {
  test.setTimeout(40_000);
  const pdfPath = testInfo.outputPath("malformed-jbig2.pdf");
  writeFileSync(pdfPath, makePdfWithMalformedJbig2());

  const fixture = await installDesktopFixture(page, {
    pdfPath,
    storyteller: true,
    double: true,
    inputMode: "image",
  });

  try {
    await page.addInitScript(() => {
      localStorage.setItem(
        "background-ocr-options",
        JSON.stringify({
          state: { enabled: true, engine: "service", url: "http://127.0.0.1:5088/ocr", grid: 1, absorb: true, delay: 80 },
          version: 0,
        }),
      );
    });
    await page.route("http://127.0.0.1:5088/ocr", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ lines: [{ text: "Scanned diagram text", x: 0.1, y: 0.1, w: 0.3, h: 0.04 }] }),
      });
    });

    await page.goto("/");
    await page.getByRole("button", { name: "Import Books", exact: true }).click();
    await expect.poll(() => fixture.books().length).toBe(1);
    await page.getByText(String(fixture.books()[0].title), { exact: true }).first().click();

    const jump = page.getByRole("textbox", { name: "Current PDF page" });
    await expect(jump).toHaveValue("1");

    // Wait for background OcrQueue to finish scanning all 3 pages including malformed JBIG2 page 3.
    await expect
      .poll(
        async () =>
          await page.evaluate(async () => {
            const req = indexedDB.open("pdf-page-ocr", 1);
            return await new Promise<boolean>((resolve) => {
              req.onsuccess = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains("pages")) return resolve(false);
                const tx = db.transaction("pages", "readonly");
                tx.objectStore("pages").getAll().onsuccess = (ev) => {
                  const rows = (ev.target as IDBRequest<Array<{ page: number }>>).result || [];
                  resolve(rows.some((r) => r.page === 3));
                };
              };
              req.onerror = () => resolve(false);
            });
          }),
        { timeout: 12_000 },
      )
      .toBe(true);

    // Worker stays responsive: open Storyteller and turn directly to malformed page 3.
    await page.getByTitle("Storyteller Mode", { exact: true }).click();
    await expect(page.locator("[data-story-status]")).toHaveAttribute("data-story-status", "playing", { timeout: 10_000 });
    await jump.fill("3");
    await jump.press("Enter");
    await expect(jump).toHaveValue("3");
    await expect(page.locator("[data-story-panel]")).toContainText("3 / 3");
    await expect(page.locator("[data-story-status]")).toHaveAttribute("data-story-status", "playing", { timeout: 10_000 });
  } finally {
    fixture.dispose();
  }
});

test("shows immediate page badge and allows turning pages while Storyteller is preparing in double-page mode", async ({ page }) => {
  test.setTimeout(35_000);
  const fixture = await installDesktopFixture(page, {
    storyteller: true,
    double: true,
    storyChunkDelayMs: 2_500,
    storyArchiveFixture: { settings: { panelCollapsed: false, showSubtitles: true } },
  });

  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Import Books", exact: true }).click();
    await expect.poll(() => fixture.books().length).toBe(1);
    await page.getByText(String(fixture.books()[0].title), { exact: true }).first().click();

    const jump = page.getByRole("textbox", { name: "Current PDF page" });
    await expect(jump).toHaveValue("1");

    await page.getByTitle("Storyteller Mode", { exact: true }).click();
    await expect(page.locator("[data-story-status]")).toHaveAttribute("data-story-status", "preparing");
    await expect(page.locator("[data-story-panel]")).toContainText("1 / 3");

    // Turn page via Storyteller Next Page button while still preparing.
    await page.getByRole("button", { name: "Next Page", exact: true }).click();
    await expect(jump).toHaveValue("2", { timeout: 5_000 });
    await expect(page.locator("[data-story-panel]")).toContainText("2 / 3");

    // Turn page via keyboard ArrowRight while preparing on page 2.
    await page.keyboard.press("ArrowRight");
    await expect(jump).toHaveValue("3", { timeout: 5_000 });
    await expect(page.locator("[data-story-panel]")).toContainText("3 / 3");
    await expect(page.locator("[data-story-status]")).toHaveAttribute("data-story-status", "playing", { timeout: 10_000 });
  } finally {
    fixture.dispose();
  }
});
