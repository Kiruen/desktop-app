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
    await button("Close tools").click();
    const highlight = (await frame.locator("[data-pdf-mark]").first().boundingBox())!;
    const x = highlight.x + highlight.width / 2;
    const y = highlight.y + highlight.height / 2;
    await page.mouse.move(x, y);
    await expect(frame.getByRole("tooltip")).toContainText("修订 Highlight");
    await expect(frame.locator("body")).toHaveCSS("cursor", "default");
    await page.mouse.click(x, y);
    await expect(frame.locator("[data-pdf-mark][data-selected]")).toHaveCount(1);
    await frame.getByRole("button", { name: "Delete annotation", exact: true }).click();
    await expect(frame.locator("[data-pdf-mark]")).toHaveCount(7);
    await button("PDF tools").click();
    await button("Undo").click();
    await expect(frame.locator("[data-pdf-mark]")).toHaveCount(8);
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

test("reflowable annotations preview selected text and open the note editor on double-click", async ({ page }) => {
  const text = "A reliable annotation keeps the entire sentence.";
  const path = "/selected/Annotations.txt";
  const desktop = await installDesktopFixture(page, { imports: {
    choose: () => [path],
    files: { [path]: Buffer.from(text) },
  } });
  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Import Books", exact: true }).click();
    await expect.poll(() => desktop.books().length).toBe(1);
    await page.getByText(desktop.books()[0].title, { exact: true }).filter({ visible: true }).first().click();
    const findReaderFrame = async () => {
      for (const frame of page.mainFrame().childFrames()) {
        if (await frame.getByText(text, { exact: true }).first().isVisible().catch(() => false)) return frame;
      }
    };
    await expect.poll(async () => Boolean(await findReaderFrame())).toBe(true);
    const frame = (await findReaderFrame())!;
    const passage = frame.getByText(text, { exact: true }).first();
    await expect(passage).toBeVisible();
    const textBox = await passage.evaluate(element => {
      const doc = element.ownerDocument;
      const range = doc.createRange();
      range.selectNodeContents(element);
      const bounds = element.getBoundingClientRect();
      const rect = range.getBoundingClientRect();
      return { left: rect.left - bounds.left, top: rect.top - bounds.top, width: rect.width, height: rect.height };
    });
    const box = (await passage.boundingBox())!;
    const left = box.x + textBox.left;
    const y = box.y + textBox.top + textBox.height / 2;
    await page.mouse.move(left, y);
    await page.mouse.down();
    await page.mouse.move(left + textBox.width, y, { steps: 10 });
    await page.mouse.up();
    const highlight = page.locator("[data-selection-popover]").getByRole("button", { name: "Highlight", exact: true });
    await highlight.click();
    const x = left + 24;
    await page.mouse.move(x, y);
    const preview = frame.locator(".foliate-note-tooltip.visible");
    await expect(preview).toContainText(text);
    await page.mouse.dblclick(x, y);
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  } finally {
    desktop.dispose();
  }
});
