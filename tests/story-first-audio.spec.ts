import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import { installDesktopFixture } from "./desktop-fixture";

test("shows live script while audio is stalled and keeps it on audio failure", async ({ page }) => {
  const fixture = await installDesktopFixture(page, {
    storyteller: true, storyChunkDelayMs: 1_000, speechStartDelayMs: 3_000,
    storyArchiveFixture: { settings: { panelCollapsed: true, showSubtitles: true } },
  });
  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Import Books", exact: true }).click();
    await expect.poll(() => fixture.books().length).toBe(1);
    await page.getByText(String(fixture.books()[0].title), { exact: true }).first().click();
    await expect(page.getByRole("textbox", { name: "Current PDF page" })).toHaveValue("1");
    await page.getByTitle("Storyteller Mode", { exact: true }).click();
    const mini = page.locator("[data-mini-subtitle]");
    await expect(mini).toHaveText("The silver key");
    expect(await fixture.savedNarrations()).toBe(0);
    const spoken = () => page.evaluate(() => (window as any).__fixtureSpeech.utterances.length);
    expect(await spoken()).toBe(0);
    await page.getByRole("button", { name: "Expand panel" }).click();
    await expect(page.locator("[data-subtitle-card]")).toContainText("The silver key unlocks");
    expect(await spoken()).toBe(0);
    await expect.poll(() => fixture.savedNarrations()).toBe(1);
    expect(await spoken()).toBe(0);
    await expect(page.locator("[data-subtitle-card]")).toContainText("System TTS did not start");
    await expect(page.locator("[data-subtitle-card]")).toContainText("The silver key unlocks a surprising mystery.");
  } finally {
    fixture.dispose();
  }
});

for (const live of [false, true]) {
  test(`starts a scanned page within five seconds with stalled native OCR (${live ? "real PDF and services" : "fixture"})`, async ({ page }) => {
    const localPdf = process.env.STORY_FIRST_AUDIO_PDF;
    test.skip(live && (!localPdf || !process.env.OLLAMA_TEST_URL), "Requires local PDF and Ollama");
    test.setTimeout(55_000);
    const pageNumber = live ? Number(process.env.STORY_FIRST_AUDIO_PAGE || 27) : 1;
    const fixture = await installDesktopFixture(page, {
      pdfPath: live ? localPdf : resolve("tests/fixtures/vision-ocr.pdf"),
      storyteller: true,
      inputMode: "image",
      double: true,
      live,
      gpuSpeech: live ? { rate: 1.3, voice: "zf_002" } : false,
      storyOcr: () => new Promise(() => {}),
      storyArchiveFixture: { settings: {
        pageInputMode: "image", imageQuality: "medium", persona: "mentor",
        condensation: "focused", perspective: "original", narrationLanguage: live ? "zh" : "auto",
        listening: { recall: 5, teaser: 1, experiments: ["gloss", "cause", "contrast"] },
        foreshadowing: "occasional", spoilerHorizonPages: 50, prefetchNextPage: true, prefetchCount: 5,
        pageTurnDelayMs: 500,
      } },
    });
    try {
      await page.goto("/");
      await page.getByRole("button", { name: "Import Books", exact: true }).click();
      await expect.poll(() => fixture.books().length).toBe(1);
      await page.getByText(String(fixture.books()[0].title), { exact: true }).first().click();
      const jump = page.getByRole("textbox", { name: "Current PDF page" });
      await expect(jump).toHaveValue("1");
      await jump.fill(String(pageNumber));
      await jump.press("Enter");
      await expect(jump).toHaveValue(String(pageNumber));
      const history = () => page.evaluate(() =>
        JSON.parse(localStorage.getItem("reader-playback-history") ?? "{}").state?.entries?.[0],
      );
      for (const action of ["uncached", "cached"]) {
        const button = action === "uncached"
          ? page.getByTitle("Storyteller Mode", { exact: true })
          : page.getByRole("button", { name: "Replay Page", exact: true });
        await button.evaluate(element => element.addEventListener("click", () => {
          document.documentElement.dataset.firstAudioClick = String(Date.now());
        }, { capture: true, once: true }));
        await button.click();
        const previous = action === "uncached" ? 0 : 1;
        await expect.poll(async () => {
          const trace = await history();
          return trace?.cacheHit === Boolean(previous) && (trace?.firstAudioMs ?? 0) > 0;
        }, { timeout: 8_000, intervals: [50, 100, 200] }).toBe(true);
        const trace = await history();
        const clicked = Number(await page.locator("html").getAttribute("data-first-audio-click"));
        expect(clicked).toBeGreaterThan(0);
        const clickToAudioMs = trace.started + trace.firstAudioMs - clicked;
        const measurement = { ...trace, clickToAudioMs };
        console.log("First audio", action, measurement);
        await test.info().attach(action, {
          body: JSON.stringify(measurement),
          contentType: "application/json",
        });
        expect(trace.page).toMatch(new RegExp(`^${pageNumber} /`));
        expect(clickToAudioMs).toBeLessThanOrEqual(5_000);
        if (action === "uncached") {
          expect(trace.firstTextMs).toBeLessThan(trace.firstAudioMs);
          await expect.poll(() => fixture.savedNarrations(), { timeout: 15_000 }).toBeGreaterThan(0);
          if (live) {
            const request = fixture.storyRequests[0] as { messages: { images?: string[] }[] };
            expect(request.messages.at(-1)?.images).toHaveLength(1);
            if (pageNumber === 27) {
              const cache = JSON.stringify(await fixture.cachedNarrations());
              expect(cache).toMatch(/蚂蚁|蚁群|昆虫/);
            }
          }
        }
      }
      if (live) expect(await page.evaluate(() => (window as any).__gpuPlayback.length)).toBeGreaterThan(0);
    } finally {
      fixture.dispose();
    }
  });
}
