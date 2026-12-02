import { expect, test, type Page } from "@playwright/test";
import { installDesktopFixture, spokenStory, summary } from "./desktop-fixture";
import { firstPage, secondPage, pdfTitle } from "./pdf-fixture";

type SpeechFixture = {
  utterances: string[];
  controls: string[];
};
type FixtureWindow = Window & { __fixtureSpeech: SpeechFixture };

const title = (page: Page, name: string) => page.getByTitle(name, { exact: true }).filter({ visible: true });

async function renderedPdfPage(page: Page, text: string) {
  await expect.poll(async () => {
    for (const frame of page.frames()) {
      if (!frame.url().startsWith("blob:")) continue;
      const rendered = await frame.evaluate((expected) => {
        const textLayer = document.querySelector(".textLayer");
        const canvas = document.querySelector("canvas");
        if (!textLayer?.textContent?.includes(expected) || !canvas?.width || !canvas.height) return false;
        // The fixture draws text in the top quarter. Assert there are actual
        // non-white opaque pixels, in addition to the extractable text layer.
        const pixels = canvas.getContext("2d")?.getImageData(
          0, 0, canvas.width, Math.floor(canvas.height / 4),
        ).data;
        return pixels?.some((pixel, index) =>
          index % 4 === 0 && pixel < 200 && pixels[index + 3] > 0,
        );
      }, text).catch(() => false);
      if (rendered) return true;
    }
    return false;
  }, { message: "PDF canvas and text layer for " + text }).toBe(true);
}

async function uploadAndOpen(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Import PDF", exact: true }).click();
  await page.getByText(pdfTitle, { exact: true }).filter({ visible: true }).first().click();
  await renderedPdfPage(page, firstPage);
}

function spoken(page: Page) {
  return page.evaluate(() => (window as FixtureWindow).__fixtureSpeech.utterances);
}

function speechControls(page: Page) {
  return page.evaluate(() => (window as FixtureWindow).__fixtureSpeech.controls);
}

test("imports a real PDF, renders and zooms it, follows its outline, and restores progress", async ({ page }) => {
  const desktop = await installDesktopFixture(page);
  try {
    await uploadAndOpen(page);
    await expect.poll(() => desktop.books()).toHaveLength(1);
    await expect(page.getByText("1 / 3", { exact: true }).filter({ visible: true })).toBeVisible();
    await expect.poll(() => desktop.books()[0]?.current_cfi).toEqual(expect.any(String));
    const firstCfi = desktop.books()[0].current_cfi;
    const firstProgress = Number(desktop.books()[0].progress);

    await page.getByRole("button", { name: "Zoom in", exact: true }).click();
    await expect(page.getByText("110%", { exact: true }).filter({ visible: true })).toBeVisible();
    await page.getByRole("button", { name: "Reset zoom", exact: true }).click();
    await expect(page.getByText("100%", { exact: true }).filter({ visible: true })).toBeVisible();

    await title(page, "Table of Contents").click();
    await page.getByText("Lighthouse", { exact: true }).filter({ visible: true }).click();
    await renderedPdfPage(page, secondPage);
    await expect(page.getByText("2 / 3", { exact: true }).filter({ visible: true })).toBeVisible();
    await expect.poll(() => Number(desktop.books()[0]?.progress)).toBeGreaterThan(firstProgress);
    await expect.poll(() => desktop.books()[0]?.current_cfi).not.toEqual(firstCfi);

    await page.reload();
    const reopenedPage = page.getByText("2 / 3", { exact: true }).filter({ visible: true });
    await expect(reopenedPage.or(page.getByText(pdfTitle, { exact: true }).filter({ visible: true }).first()).first()).toBeVisible();
    if (!(await reopenedPage.isVisible())) {
      await page.getByText(pdfTitle, { exact: true }).filter({ visible: true }).first().click();
    }
    await renderedPdfPage(page, secondPage);
    await expect(reopenedPage).toBeVisible();
    expect(desktop.books()).toHaveLength(1);
    expect(desktop.unknownCommands).toEqual([]);
  } finally {
    desktop.dispose();
  }
});

test("reads extracted PDF text aloud and routes pause, resume, and stop to the selected engine", async ({ page }) => {
  const desktop = await installDesktopFixture(page);
  try {
    await uploadAndOpen(page);
    await title(page, "Text-to-Speech").click();

    await expect.poll(() => spoken(page)).toContain(firstPage);
    await page.getByRole("button", { name: "Pause reading", exact: true }).click();
    await expect.poll(() => speechControls(page)).toContain("pause");
    await page.getByRole("button", { name: "Start reading", exact: true }).click();
    await expect.poll(() => spoken(page)).toEqual([firstPage, firstPage]);
    const cancelsBeforeStop = (await speechControls(page)).filter((control) => control === "cancel").length;
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect.poll(async () => (await speechControls(page)).filter((control) => control === "cancel").length)
      .toBe(cancelsBeforeStop + 1);
    await expect(page.getByRole("button", { name: "Start reading", exact: true })).toBeVisible();
    expect(desktop.unknownCommands).toEqual([]);
  } finally {
    desktop.dispose();
  }
});

test("streams a story from current PDF text, plays it and reuses the saved narration", async ({ page }) => {
  const desktop = await installDesktopFixture(page, { storyteller: true });
  try {
    await uploadAndOpen(page);
    await title(page, "Storyteller Mode").click();
    await expect.poll(() => spoken(page)).toContain(spokenStory);
    await expect(page.getByText(spokenStory, { exact: false }).filter({ visible: true }).first()).toBeVisible();
    expect(desktop.storyRequests).toHaveLength(1);
    expect(JSON.stringify(desktop.storyRequests[0])).toContain(firstPage);
    expect(desktop.storyRequests[0]).toMatchObject({ model: "fixture-model", stream: true });
    await title(page, "Cross-Page Memory").click();
    await expect(page.getByText(summary, { exact: true }).filter({ visible: true })).toBeVisible();
    await page.keyboard.press("Escape");

    await title(page, "Storyteller Mode").click();
    await title(page, "Storyteller Mode").click();
    await expect.poll(() => spoken(page)).toEqual([spokenStory, spokenStory]);
    expect(desktop.storyRequests).toHaveLength(1);
    expect(desktop.unknownCommands).toEqual([]);
  } finally {
    desktop.dispose();
  }
});
for (const inputMode of ["text", "smart", "image"] as const) {
  test("live Ollama narrates the displayed PDF using " + inputMode, async ({ page }) => {
    test.skip(!process.env.OLLAMA_TEST_URL, "Set OLLAMA_TEST_URL to exercise a real model");
    test.setTimeout(150000);
    const desktop = await installDesktopFixture(page, { storyteller: true, live: true, inputMode });
    try {
      await uploadAndOpen(page);
      const start = Date.now();
      await title(page, "Storyteller Mode").click();
      await expect.poll(() => spoken(page), { timeout: 65000, intervals: [50] }).not.toEqual([]);
      const first = (await spoken(page))[0];
      console.log("First speech", inputMode, Date.now() - start, "ms", first);
      const payload = desktop.storyRequests[0] as { model: string; messages: { content: string; images?: string[] }[] };
      expect(payload.model).toBe(process.env.OLLAMA_TEST_MODEL || "qwen3.5:9b");
      const source = payload.messages.at(-1)!;
      if (inputMode === "image") {
        expect(source.images?.[0]).toMatch(/^\/9j\//);
        expect(source.images![0].length).toBeLessThan(160000);
      } else {
        expect(source.content).toContain(firstPage);
        expect(source.content).not.toContain(secondPage);
        expect(source.images).toBeUndefined();
      }
      // Wait for the finished page to be saved, then verify a replay starts without inference.
      await expect.poll(() => desktop.savedNarrations(), { timeout: 45000 }).toBeGreaterThan(0);
      expect(JSON.stringify(desktop.cachedNarrations())).toMatch(/silver|clockmaker|key|钟表|钥匙/i);
      const requests = desktop.storyRequests.length;
      const before = (await spoken(page)).length;
      await page.getByRole("button", { name: "Replay Page", exact: true }).click();
      await expect.poll(async () => (await spoken(page)).length).toBeGreaterThan(before);
      expect(desktop.storyRequests.length).toBe(requests);
      if (inputMode === "text") {
        await page.getByRole("button", { name: "Next Page", exact: true }).filter({ visible: true }).last().click();
        await renderedPdfPage(page, secondPage);
        await expect.poll(() => desktop.savedNarrations(), { timeout: 45000 }).toBe(2);
        const next = (desktop.storyRequests.at(-1) as typeof payload).messages.at(-1)!.content;
        expect(next).toContain(secondPage);
        expect(next).toContain("前情");
        expect(JSON.stringify(desktop.cachedNarrations())).toMatch(/lighthouse|灯塔/i);
        await page.getByRole("button", { name: "Clear Page Cache & Regenerate", exact: true }).click();
        await expect.poll(() => desktop.storyRequests.length).toBe(requests + 2);
      }
      expect(desktop.unknownCommands).toEqual([]);
    } finally { desktop.dispose(); }
  });
}

test("prefetches both adjacent pages from the middle without moving the reader", async ({ page }) => {
  const desktop = await installDesktopFixture(page, { storyteller: true, prefetch: true });
  try {
    await uploadAndOpen(page);
    await title(page, "Table of Contents").click();
    await page.getByText("Lighthouse", { exact: true }).filter({ visible: true }).click();
    await renderedPdfPage(page, secondPage);
    await title(page, "Storyteller Mode").click();
    await expect.poll(() => desktop.savedNarrations()).toBe(3);
    const requests = desktop.storyRequests.map(request => JSON.stringify(request));
    expect(requests[0]).toContain(secondPage);
    expect(requests[1]).toContain("travelers");
    expect(requests[2]).toContain(firstPage);
    expect(requests[2]).not.toContain("前情：");
    await renderedPdfPage(page, secondPage);
    await page.getByRole("button", { name: "Previous Page", exact: true }).last().click();
    await renderedPdfPage(page, firstPage);
    await expect.poll(() => spoken(page)).toHaveLength(2);
    expect(desktop.storyRequests).toHaveLength(3);
  } finally { desktop.dispose(); }
});

test("displays the loaded model from the live Ollama management endpoint", async ({ page }) => {
  test.skip(!process.env.OLLAMA_TEST_URL, "Set OLLAMA_TEST_URL to exercise a real server");
  const desktop = await installDesktopFixture(page, { live: true, storyteller: true });
  try {
    await page.goto("/");
    await page.getByText("Settings", { exact: true }).filter({ visible: true }).first().click();
    await page.getByText("AI", { exact: true }).filter({ visible: true }).first().click();
    const panel = page.getByRole("region", { name: "Ollama" });
    if (!await panel.isVisible()) await page.getByText("Test LLM", { exact: true }).first().click();
    await expect(panel).toContainText("VRAM");
    await expect(panel).toContainText(process.env.OLLAMA_TEST_MODEL || "qwen3.5:9b");
    await panel.getByRole("button", { name: /Keep loaded/ }).click();
    await expect(panel).toContainText("Resident", { timeout: 30000 });
    expect(desktop.unknownCommands).toEqual([]);
  } finally { desktop.dispose(); }
});

test("exercises every storyteller setting and toggles the spoken source on the rendered PDF", async ({ page }) => {
  const desktop = await installDesktopFixture(page, { storyteller: true });
  test.setTimeout(100000);
  const marked = async () => (await Promise.all(page.frames().map(frame =>
    frame.locator("[data-story-source]").count().catch(() => 0)))).reduce((a, b) => a + b, 0);
  try {
    await uploadAndOpen(page);
    await title(page, "Storyteller Mode").click();
    await expect.poll(marked).toBeGreaterThan(0);
    await title(page, "Storyteller Settings").click();
    const options = page.getByRole("dialog").filter({ hasText: "Narrator Style" });
    const select = async (name: string, key: string, value: unknown) => {
      await options.getByRole("button", { name, exact: false }).first().click();
      await expect.poll(() => desktop.settings()[key]).toBe(value);
    };
    for (const [name, value] of [["Master Storyteller", "storyteller"], ["Insightful Guide", "mentor"],
      ["Custom", "custom"], ["Bedtime Parent", "bedtime"]]) {
      await select(name, "persona", value);
      if (value === "custom") {
        await options.getByPlaceholder(/Describe the narrator/).fill("Tell the facts.");
        await expect.poll(() => desktop.settings().customPersonaPrompt).toBe("Tell the facts.");
      }
    }
    await select("PDF Image", "pageInputMode", "image");
    for (const [label, value] of [["High", "high"], ["Balanced", "medium"], ["Fast / Small", "low"]])
      await select(label, "imageQuality", value);
    await select("Smart", "pageInputMode", "smart");
    await select("Text (Default)", "pageInputMode", "text");
    for (const [label, value] of [["Faithful", "faithful"], ["Concise", "concise"], ["Balanced", "balanced"]])
      await select(label, "condensation", value);
    for (const [label, value] of [["Off", "off"], ["Every Page", "every-page"], ["Occasional", "occasional"]])
      await select(label, "foreshadowing", value);
    for (const [label, value] of [["Chinese", "zh"], ["English", "en"], ["Follow Book", "auto"]])
      await select(label, "narrationLanguage", value);
    const highlight = options.getByRole("switch", { name: "Highlight Spoken Passage" });
    await highlight.click();
    await expect.poll(marked).toBe(0);
    await highlight.click();
    await expect.poll(marked).toBeGreaterThan(0);
    for (const [name, key] of [["Show Live Subtitles", "showSubtitles"], ["Big-Book Double Spread", "preferDoublePageSpread"],
      ["Prefetch Next Page", "prefetchNextPage"]]) {
      const before = desktop.settings()[key];
      await options.getByRole("switch", { name }).click();
      await expect.poll(() => desktop.settings()[key]).toBe(!before);
    }
    const sliders = options.getByRole("slider");
    await expect(sliders).toHaveCount(3);
    for (const [i, key] of ["spoilerHorizonPages", "prefetchCount", "pageTurnDelayMs"].entries()) {
      const before = desktop.settings()[key];
      await sliders.nth(i).press(before ? "Home" : "End");
      await expect.poll(() => desktop.settings()[key]).not.toBe(before);
    }
  } finally { desktop.dispose(); }
});
