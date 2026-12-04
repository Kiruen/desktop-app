import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devices, expect, test } from "@playwright/test";
import { installDesktopFixture } from "./desktop-fixture";
import { makePdf } from "./pdf-fixture";

test("library folder imports direct books, converts TXT and skips duplicates", async ({ page }) => {
  const directory = "/selected";
  const pdf = makePdf();
  const desktop = await installDesktopFixture(page, { imports: {
    choose: folder => folder ? directory : null,
    folders: [directory, directory + "/nested"],
    files: {
      [directory + "/sample.PDF"]: pdf,
      [directory + "/copy.pdf"]: pdf,
      [directory + "/100%.TXT"]: Buffer.from("Chapter 1\nA reliable import preserves the entire text."),
      [directory + "/skip.png"]: Buffer.from("not a book"),
      [directory + "/nested/skip.TXT"]: Buffer.from("This nested book must remain outside the library."),
    },
  } });
  try {
    await page.goto("/");
    const button = page.getByRole("button", { name: "Import Folder", exact: true });
    await button.click();
    await expect(page.getByText("Imported 2, skipped 1 duplicate book(s), failed 0")).toBeVisible();
    await expect.poll(() => desktop.books().length).toBe(2);
    expect(desktop.books().map(book => book.format).sort()).toEqual(["pdf", "txt"]);
    expect(desktop.filePaths().some(path => /\/books\/[^/]+\.epub$/.test(path))).toBe(true);
    await button.click();
    await expect(page.getByText("Imported 0, skipped 3 duplicate book(s), failed 0")).toBeVisible();
    expect(desktop.books()).toHaveLength(2);
  } finally {
    desktop.dispose();
  }
});

test("file and folder cancellation, empty directory, access error and partial failure", async ({ page }) => {
  let selection: string | string[] | null = null;
  const desktop = await installDesktopFixture(page, { imports: {
    choose: () => selection, folders: ["/empty", "/denied"], deniedFolder: "/denied",
  } });
  try {
    await page.goto("/");
    const folder = page.getByRole("button", { name: "Import Folder", exact: true });
    const files = page.getByRole("button", { name: "Import Books", exact: true });
    await files.click();
    await folder.click();
    await expect(folder).toBeEnabled();
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
    selection = "/empty";
    await folder.click();
    await expect(page.getByText("No supported books were found.")).toBeVisible();
    selection = "/denied";
    await folder.click();
    await expect(page.getByText("Unable to import books.")).toBeVisible();
    await expect(page.getByText(/Permission denied/)).toBeVisible();
    selection = ["/fixtures/missing.pdf", "/fixtures/sample.pdf"];
    await files.click();
    await expect(page.getByText("Imported 1, skipped 0 duplicate book(s), failed 1")).toBeVisible();
    await expect(page.getByText("missing.pdf", { exact: true })).toBeVisible();
    await expect.poll(() => desktop.books().length).toBe(1);
  } finally {
    desktop.dispose();
  }
});

test.describe("mobile folder picker", () => {
  test.use({ userAgent: devices["Pixel 7"].userAgent, viewport: devices["Pixel 7"].viewport, hasTouch: true, isMobile: true });
  test("preserves multi-chunk files, excludes nested books and removes staging data", async ({ page }) => {
    const folder = await mkdtemp(join(tmpdir(), "reader-book-selection-"));
    const desktop = await installDesktopFixture(page);
    try {
      const bytes = Buffer.concat([makePdf(), Buffer.alloc(1024 * 1024 + 1, 32)]);
      await writeFile(join(folder, "sample.PDF"), bytes);
      await mkdir(join(folder, "nested"));
      await writeFile(join(folder, "nested", "ignore.txt"), "Nested text.");
      await page.goto("/");
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Import Folder", exact: true }).tap();
      await (await chooser).setFiles(folder);
      await expect(page.getByText("Imported 1, skipped 0 duplicate book(s), failed 0")).toBeVisible();
      await expect.poll(() => desktop.books().length).toBe(1);
      const { createHash } = await import("node:crypto");
      expect(desktop.books()[0].file_hash).toBe(createHash("sha256").update(bytes).digest("hex"));
      await expect.poll(() => desktop.filePaths().some(path => path.includes("/book-import/"))).toBe(false);
    } finally {
      desktop.dispose();
      await rm(folder, { recursive: true, force: true });
    }
  });
});
