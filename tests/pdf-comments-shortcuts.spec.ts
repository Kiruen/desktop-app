import { test, expect, type Page } from "@playwright/test";
import { installDesktopFixture } from "./desktop-fixture";
import { pdfTitle } from "./pdf-fixture";

async function openPdf(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Import Books", exact: true }).click();
  await page.getByText(pdfTitle, { exact: true }).filter({ visible: true }).first().click();
  await expect(page.locator("[data-pdf-tools] input[inputmode=numeric]")).toHaveValue("1");
}

test("double-click edits the content and identity of all eight PDF markup types", async ({ page }) => {
  test.setTimeout(120000);
  const desktop = await installDesktopFixture(page);
  try {
    await openPdf(page);
    const dock = page.locator("[data-pdf-tools]");
    const button = (name: string) => dock.getByRole("button", { name, exact: true });
    await button("PDF tools").click();
    const kinds = ["Highlight", "Underline", "Strikeout", "Rectangle", "Pen", "Ellipse", "Line", "Sticky note"];
    const editor = page.getByRole("dialog");
    for (const [index, kind] of kinds.entries()) {
      await button(kind).click();
      const frame = page.frames().find(f => f.url().startsWith("blob:"))!;
      const area = frame.locator("svg[data-pdf-marks]");
      const rect = (await area.boundingBox())!;
      const x = rect.x + rect.width * (.48 + (index % 2) * .18);
      const y = rect.y + rect.height * (.14 + Math.floor(index / 2) * .09);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x+45, y+14, { steps: 5 });
      await page.mouse.up();
      await expect(dock.getByLabel("Find annotation").locator("option")).toHaveCount(index + 2);
      await page.mouse.dblclick(kind === "Sticky note" ? x : x+22, kind === "Sticky note" ? y : y+7);
      await expect(editor.getByRole("heading")).toHaveText(kind + " · Page 1");
      await expect(editor.getByText("Unrecorded")).toHaveCount(0);
      await editor.getByLabel("Annotation text").fill("修订 " + kind);
      await editor.getByLabel("Author").fill("读者甲");
      await editor.getByRole("button", { name: "Save", exact: true }).click();
      await expect(editor).toHaveCount(0);
      await expect(dock.getByLabel("Annotation text")).toHaveValue("修订 " + kind);
    }
    await button("Undo").click();
    await expect(dock.getByLabel("Annotation text")).toHaveValue("");
    await button("Redo").click();
    await dock.getByText("Edit and export a PDF copy").click();
    await button("Save PDF copy").click();
    await expect.poll(() => desktop.exportedPdf()?.length ?? 0).toBeGreaterThan(0);
    const { PDFDocument, PDFName } = await import("../packages/app/node_modules/pdf-lib/cjs/index.js");
    const pdf = await PDFDocument.load(desktop.exportedPdf()!);
    const annots = pdf.getPage(0).node.Annots()!;
    expect(annots.size()).toBe(8);
    const ids = new Set();
    for (let i = 0; i < annots.size(); i++) {
      const dict = pdf.context.lookup(annots.get(i)) as any;
      const field = (key: string) => dict.get(PDFName.of(key)).decodeText();
      expect(field("Contents")).toBe("修订 " + kinds[i]);
      expect(field("T")).toBe("读者甲");
      expect(field("CreationDate")).toMatch(/^D:/);
      expect(field("M")).toMatch(/^D:/);
      ids.add(field("NM"));
    }
    expect(ids.size).toBe(8);
    await page.reload();
    const book = page.getByText(pdfTitle, { exact: true }).filter({ visible: true }).first();
    await book.click();
    await button("PDF tools").click();
    const frame = page.frames().find(f => f.url().startsWith("blob:"))!;
    const rect = (await frame.locator("svg[data-pdf-marks]").boundingBox())!;
    await page.mouse.dblclick(rect.x+rect.width*.48+22, rect.y+rect.height*.14+7);
    await expect(editor.getByLabel("Annotation text")).toHaveValue("修订 Highlight");
    await expect(editor.getByLabel("Author")).toHaveValue("读者甲");
    await editor.getByLabel("Annotation text").fill("cancelled");
    await editor.getByRole("button", { name: "Cancel" }).click();
    await expect(dock.getByLabel("Annotation text")).toHaveValue("修订 Highlight");
  } finally {
    desktop.dispose();
  }
});

test("records ordered PDF shortcuts, resolves a single-key prefix, and ignores text entry and held keys", async ({ page }) => {
  test.setTimeout(85000);
  const desktop = await installDesktopFixture(page);
  try {
    await openPdf(page);
    const dock = page.locator("[data-pdf-tools]");
    const button = (name: string) => dock.getByRole("button", { name, exact: true });
    await button("PDF tools").click();
    await button("Customize shortcuts").click();
    const dialog = page.getByRole("dialog");
    for (const [command, keys] of [["next", ["s"]], ["last", ["s","s"]], ["first", ["g", "Home"]]] as const) {
      const row = dialog.locator("[data-shortcut=" + command + "]");
      await row.getByRole("button", { name: "Add shortcut" }).click();
      for (const key of keys) await page.keyboard.press(key);
      await expect(row.getByRole("button", { name: "Remove " + keys.map(k=>k==="Home" ? k : k.toUpperCase()).join(","), exact: true })).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await button("Close tools").click();
    const number = dock.getByLabel("Current PDF page");
    const type = async (...keys: string[]) => {
      for (const key of keys) await page.keyboard.press(key);
    };
    await type("s");
    await expect(number).toHaveValue("1");
    await expect(number).toHaveValue("2");
    await type("g", "Home");
    await expect(number).toHaveValue("1");
    await type("s","s");
    await expect(number).toHaveValue("3");
    await type("g", "Home");
    await expect(number).toHaveValue("1");
    await page.keyboard.down("s");
    await page.keyboard.down("s");
    await page.keyboard.up("s");
    await expect(number).toHaveValue("2");
    await page.keyboard.press("s");
    await number.focus();
    await number.press("s");
    await number.fill("2");
    await page.waitForTimeout(1050);
    await expect(number).toHaveValue("2");
    await page.reload();
    const book = page.getByText(pdfTitle, { exact: true }).filter({ visible: true }).first();
    await book.click();
    await expect(number).toHaveValue("2");
    const readerFrame = page.frames().find(f => f.url().startsWith("blob:"))!;
    await expect(readerFrame.locator("svg[data-pdf-marks]")).toHaveCount(1);
    await readerFrame.locator("body").press("s");
    await readerFrame.locator("body").press("s");
    await expect(number).toHaveValue("3");
  } finally {
    desktop.dispose();
  }
});
