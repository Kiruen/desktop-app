import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import { installDesktopFixture } from "./desktop-fixture";

const shelf = JSON.parse(process.env.READER_TEST_SHELF ?? "[]") as Array<{
  name: string;
  path: string;
  pages: number[];
  audioPages?: number[];
}>;

for (const book of shelf) {
  test(`shelf narration and theme: ${book.name}`, async ({ page }, info) => {
    test.setTimeout(45_000 * book.pages.length + 15_000);
    const fixture = await installDesktopFixture(page, {
      pdfPath: book.path, live: true, storyteller: true,
      gpuSpeech: Boolean(process.env.READER_TEST_GPU && book.audioPages?.length),
      storyArchiveFixture: { settings: {
        pageInputMode: "smart", narrationLanguage: "zh", prefetchNextPage: false,
        preferDoublePageSpread: false, panelCollapsed: false, pageTurnDelayMs: 30_000,
      } },
    });
    try {
      await page.goto("/");
      await page.getByRole("button", { name: "Import Books", exact: true }).click();
      await expect.poll(() => fixture.books().length).toBe(1);
      await page.getByText(String(fixture.books()[0].title), { exact: true }).first().click();
      const jump = page.getByRole("textbox", { name: "Current PDF page" });
      await expect(jump).toHaveValue("1");
      const toggle = page.getByTitle("Storyteller Mode", { exact: true });
      for (const number of book.pages) {
        await jump.fill(String(number));
        await jump.press("Enter");
        await expect(jump).toHaveValue(String(number));
        await toggle.click();
        const pageKey = `fixed:${number - 1}`;
        const read = async () => (await fixture.cachedNarrations() as Array<{ pageKey: string; script: string }>)
          .find(record => record.pageKey === pageKey)?.script;
        await expect.poll(read, { timeout: 37_000 }).toBeTruthy();
        const script = (await read())!;
        await info.attach(`page-${number}`, { body: script, contentType: "text/plain" });
        console.log(`${book.name} p${number}: ${script.slice(0, 150)}`);
        expect.soft(script, `page ${number}`).not.toMatch(/第一推动丛书|FIRST\s*MOVER|---(?:SUMMARY|HOOK|正文)---|(?:^|[。！？\n])\s*(?:本页原文|正文)\s*[:：]|^复杂\s*[|｜]\s*第/u);
        if (book.name === "Java 虚拟机") {
          expect.soft(script, `page ${number}`).not.toMatch(/深入浅出\s*[:：]?\s*Java\s*虚拟机设计与实现/i);
        }
        if (book.audioPages?.includes(number)) {
          const playback = () => page.evaluate(() => {
            const history = JSON.parse(localStorage.getItem("reader-playback-history") ?? "{}");
            return history.state?.entries?.[0] as { cacheHit?: boolean; firstAudioMs?: number } | undefined;
          });
          await expect.poll(async () => (await playback())?.firstAudioMs ?? 0).toBeGreaterThan(0);
          const requests = fixture.storyRequests.length;
          await page.getByRole("button", { name: "Replay Page", exact: true }).click();
          await expect.poll(async () => {
            const latest = await playback();
            return latest?.cacheHit === true && (latest.firstAudioMs ?? 0) > 0;
          }).toBe(true);
          expect(fixture.storyRequests).toHaveLength(requests);
        }
        await toggle.click();
      }
    } finally {
      fixture.dispose();
    }
  });
}

for (const name of ["mixed-page.pdf", "vision-ocr.pdf"]) {
  test(`PDF themes apply to the whole page: ${name}`, async ({ page }) => {
    const fixture = await installDesktopFixture(page, { pdfPath: resolve("tests/fixtures", name) });
    try {
      await page.goto("/");
      await page.getByRole("button", { name: "Import Books", exact: true }).click();
      await expect.poll(() => fixture.books().length).toBe(1);
      await page.getByText(String(fixture.books()[0].title), { exact: true }).first().click();
      await expect.poll(() => page.frames().some(frame => frame.url().startsWith("blob:"))).toBe(true);
      const canvas = page.frames().find(frame => frame.url().startsWith("blob:"))!.locator("#canvas canvas");
      for (const theme of ["dark", "sepia", "light"]) {
        await page.evaluate(value => document.documentElement.setAttribute("data-theme", value), theme);
        await expect.poll(() => canvas.evaluate(node => getComputedStyle(node).filter))
          .toMatch(theme === "light" ? /^none$/ : theme === "dark" ? /^invert\(/ : /sepia\(/);
      }
    } finally {
      fixture.dispose();
    }
  });
}
