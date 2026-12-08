import { expect, test, type Page } from "@playwright/test";
import { installDesktopFixture, spokenStory, summary } from "./desktop-fixture";
import { firstPage, secondPage, thirdPage, pdfTitle } from "./pdf-fixture";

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
  await page.getByRole("button", { name: "Import Books", exact: true }).click();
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
    await expect(page.getByRole("button", { name: "Reset to actual size" })).toHaveText("110%");
    await page.getByRole("button", { name: "Reset zoom", exact: true }).click();
    await expect(page.getByRole("button", { name: "Reset to actual size" })).toHaveText("100%");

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
    await expect(page.getByRole("dialog").getByText(summary, { exact: true })).toBeVisible();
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
      expect(JSON.stringify(await desktop.cachedNarrations())).toMatch(/silver|clockmaker|key|钟表|钥匙/i);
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
        expect(JSON.stringify(await desktop.cachedNarrations())).toMatch(/lighthouse|灯塔/i);
        await page.getByRole("button", { name: "Clear Page Cache & Regenerate", exact: true }).click();
        await expect.poll(() => desktop.storyRequests.length).toBe(requests + 2);
      }
      expect(desktop.unknownCommands).toEqual([]);
    } finally { desktop.dispose(); }
  });
}

test("prefetches only forward pages from the middle without moving the reader", async ({ page }) => {
  const desktop = await installDesktopFixture(page, { storyteller: true, prefetch: true });
  try {
    await uploadAndOpen(page);
    await title(page, "Table of Contents").click();
    await page.getByText("Lighthouse", { exact: true }).filter({ visible: true }).click();
    await renderedPdfPage(page, secondPage);
    await title(page, "Storyteller Mode").click();
    await expect.poll(() => desktop.savedNarrations()).toBe(2);
    const requests = desktop.storyRequests.map(request => JSON.stringify(request));
    expect(requests[0]).toContain(secondPage);
    expect(requests[1]).toContain("travelers");
    await renderedPdfPage(page, secondPage);
    await page.getByRole("button", { name: "Previous Page", exact: true }).last().click();
    await renderedPdfPage(page, firstPage);
    await expect.poll(() => spoken(page)).toHaveLength(2);
    await expect.poll(() => desktop.storyRequests.length).toBe(3);
    expect(JSON.stringify(desktop.storyRequests[2])).toContain(firstPage);
    expect(JSON.stringify(desktop.storyRequests[2])).not.toContain("前情：");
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
    await expect(panel).toContainText("Reported resident", { timeout: 30000 });
    await panel.getByRole("button", { name: "Verify inference" }).click();
    await expect(panel.getByRole("status")).toContainText("Inference verified");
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
    await page.getByText("Listening experience",{exact:true}).click();
    for(const name of ["Recall earlier pages","Teaser frequency"]){
      const slider=page.getByRole("slider",{name,exact:true});
      await slider.press("Home");
      for(let value=0;value<=7;value++){
        await expect(slider).toHaveValue(String(value));
        if(value<7)await slider.press("ArrowRight");
      }
    }
    for(const name of ["Term in plain words","Cause and effect","Distinguish similar ideas","Spoken signposts","Recall question"]){
      const box=page.getByRole("checkbox",{name,exact:true});await box.check();await expect(box).toBeChecked();await box.uncheck();
    }
    await page.getByText("Listening experience",{exact:true}).click();

    const options = page.getByRole("dialog").filter({ hasText: "Narrator Style" });
    const select = async (name: string, key: string, value: unknown) => {
      const candidates = options.getByRole("button", { name, exact: false });
      await (key === "condensation" ? candidates.last() : candidates.first()).click();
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
    await select("Text first (include figures)", "pageInputMode", "text");
    for (const [label, value] of [["Extended","expanded"],["Guided","guided"],["Detailed","detailed"],["Faithful","faithful"],["Narrative","narrative"],["Focused","focused"],["Concise","concise"],["Brief","brief"],["Quick gist","gist"],["Balanced","balanced"]])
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
    const sliders = options.getByRole("slider").filter({ visible: true }).and(options.locator("[role=slider]"));
    await expect(sliders).toHaveCount(3);
    for (const [i, key] of ["spoilerHorizonPages", "prefetchCount", "pageTurnDelayMs"].entries()) {
      const before = desktop.settings()[key];
      await sliders.nth(i).press(before ? "Home" : "End");
      await expect.poll(() => desktop.settings()[key]).not.toBe(before);
    }
  } finally { desktop.dispose(); }
});

test("reuses settings variants, clears their selected scope and moves the panel without inference", async ({page}) => {
  const desktop = await installDesktopFixture(page, { storyteller: true });
  try {
    await uploadAndOpen(page);
    await title(page, "Storyteller Mode").click();
    await expect.poll(() => desktop.savedNarrations()).toBe(1);
    const panel = page.locator("[data-story-panel]");
    const button = (name: string) => panel.getByRole("button", { name, exact: true });
    const configure = async (name: string) => {
      await title(page, "Storyteller Settings").click();
      await page.getByRole("button", {name, exact: true}).click();
      await page.keyboard.press("Escape");
    };
    await configure("Third-person retelling");
    await button("Replay Page").click();
    await expect.poll(() => desktop.savedNarrations()).toBe(2);
    expect(JSON.stringify(desktop.storyRequests.at(-1))).toContain("客观转述");
    await configure("Follow the book");
    await button("Replay Page").click();
    await expect.poll(() => spoken(page)).toHaveLength(3);
    expect(desktop.storyRequests).toHaveLength(2);
    await button("Collapse panel").click();
    await expect(button("Replay Page")).toHaveCount(0);
    const subtitle = panel.locator("[data-mini-subtitle]");
    await expect(subtitle).toHaveText(spokenStory);
    const pause = panel.getByRole("button", { name: "Paused", exact: true });
    if (await pause.count()) {
      await pause.click();
      await expect(subtitle).toHaveText(spokenStory);
    }
    const grip = await button("Move storyteller panel").boundingBox();
    const before = await panel.boundingBox();
    await page.mouse.move(grip!.x + 6, grip!.y + 6);
    await page.mouse.down();
    await page.mouse.move(grip!.x + 206, grip!.y - 160, {steps: 8});
    await page.mouse.up();
    await expect.poll(async () => (await panel.boundingBox())!.y).toBeLessThan(before!.y - 100);
    await button("Expand panel").click();
    await title(page, "Storyteller Settings").click();
    await page.getByRole("slider", {name: "Panel opacity"}).press("Home");
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCSS("opacity", "0.35");
    expect(desktop.storyRequests).toHaveLength(2);
    await button("Clear Page Cache & Regenerate").click();
    await expect.poll(() => desktop.savedNarrations()).toBe(1);
    expect(desktop.storyRequests).toHaveLength(3);
    await button("Clear Book Cache").click();
    await expect.poll(() => desktop.savedNarrations()).toBe(0);
    await expect.poll(() => spoken(page)).toHaveLength(4);
    await button("Replay Page").click();
    await expect.poll(() => desktop.storyRequests.length).toBe(4);
  } finally {desktop.dispose();}
});

test("turns within a double-page spread and retains both rapid navigation clicks", async ({page}) => {
  const desktop = await installDesktopFixture(page, { storyteller: true, double: true });
  try {
    await uploadAndOpen(page);
    await title(page, "Storyteller Mode").click();
    await expect.poll(() => desktop.savedNarrations()).toBe(1);
    const dock = page.locator("[data-story-panel]");
    const next = dock.getByRole("button", {name: "Next Page", exact: true});
    const prev = dock.getByRole("button", {name: "Previous Page", exact: true});
    await next.dblclick({delay: 30});
    await expect(dock.getByText("3 / 3", {exact: true})).toBeVisible();
    await expect.poll(() => JSON.stringify(desktop.storyRequests.at(-1))).toContain("travelers");
    await prev.click();
    await expect(dock.getByText("2 / 3", {exact: true})).toBeVisible();
    await renderedPdfPage(page, secondPage);
    await title(page, "Inspect Prompt").click();
    await expect(page.getByRole("dialog")).toContainText(secondPage);
    await page.keyboard.press("Escape");
    await prev.click();
    await expect(dock.getByText("1 / 3", {exact: true})).toBeVisible();
    await expect(dock.getByText("Cached", {exact: true})).toBeVisible();
    await expect(prev).toBeDisabled();
    await expect(dock.getByText("1 / 3", {exact: true})).toBeVisible();
  } finally {desktop.dispose();}
});

test("jumping to an uncached page recovers a silent voice and ignores the superseded page", async ({page}) => {
  const desktop = await installDesktopFixture(page, {storyteller: true});
  try {
    await uploadAndOpen(page);
    await title(page, "Storyteller Mode").click();
    await expect.poll(() => spoken(page)).toContain(spokenStory);
    await page.evaluate(() => {
      const synth = window.speechSynthesis;
      const speak = synth.speak.bind(synth);
      synth.speak = utterance => {
        synth.speak = speak;
        // WebView accepted the utterance after a cancellation but sent no start event.
      };
    });
    const number = page.getByRole("textbox", {name: "Current PDF page"});
    await number.fill("3"); await number.press("Enter");
    await expect.poll(async () => (await spoken(page)).at(-1)).toBe(thirdPage);
    await number.fill("2"); await number.press("Enter");
    await expect.poll(async () => (await spoken(page)).at(-1)).toBe(secondPage);
    await number.fill("3"); await number.press("Enter");
    await expect.poll(async () => (await spoken(page)).at(-1)).toBe(thirdPage);
    await expect(page.locator("[data-story-panel]")).toContainText("3 / 3");
  } finally {desktop.dispose();}
});

test("reader tooltips and the page context menu remain visible and keyboard accessible", async ({page}) => {
  const desktop = await installDesktopFixture(page, {storyteller: true});
  try {
    await uploadAndOpen(page);
    await title(page, "Storyteller Mode").click();
    await expect.poll(() => spoken(page)).toContain(spokenStory);
    const panel = page.locator("[data-story-panel]");
    const replay = panel.getByRole("button", {name:"Replay Page",exact:true});
    const checkTip = async () => {
      await expect(page.getByRole("tooltip")).toHaveText("Replay Page");
      await expect.poll(() => page.evaluate(() => {
        const tip = document.querySelector<HTMLElement>("[data-radix-popper-content-wrapper] [data-side]");
        if (!tip) return false;
        const box = tip.getBoundingClientRect();
        const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return tip.contains(top) && box.top >= 0 && box.right <= window.innerWidth;
      })).toBe(true);
    };
    await replay.hover(); await checkTip();
    await page.mouse.move(1,1); await page.keyboard.press("Tab"); await replay.focus(); await checkTip();
    const doc = page.frames().find(frame => frame.url().startsWith("blob:"))!;
    await doc.locator("canvas").first().click({button:"right",position:{x:90,y:90},force:true});
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem",{name:"Copy selected text"})).toBeDisabled();
    await menu.getByRole("menuitem",{name:"Next page",exact:true}).focus();
    await page.keyboard.press("Enter"); await expect(menu).toHaveCount(0);
    await expect(page.getByRole("textbox",{name:"Current PDF page"})).toHaveValue("2");
  } finally { desktop.dispose(); }
});

for (const sample of ["text", "scan"] as const) {
  test("grounds speech in a supplied " + sample + " PDF sample", async ({ page }) => {
    const pdfPath = process.env[sample === "scan" ? "STORY_SCAN_PDF" : "STORY_TEXT_PDF"];
    test.skip(!pdfPath || !process.env.OLLAMA_TEST_URL, "Requires local sample PDF and Ollama");
    test.setTimeout(120000);
    const desktop = await installDesktopFixture(page, { storyteller: true, live: true, pdfPath,
      inputMode: "smart", personaPrompt: sample === "scan" ? process.env.STORY_SCAN_INSTRUCTION : undefined });
    try {
      await page.goto("/");
      await page.getByRole("button", {name: "Import Books", exact: true}).click();
      await expect.poll(() => desktop.books().length).toBe(1);
      const name = String(desktop.books()[0].title);
      await page.getByText(name, {exact:true}).filter({visible:true}).first().click();
      await title(page, "Storyteller Mode").click();
      await expect.poll(() => desktop.savedNarrations(), {timeout: 75000}).toBe(1);
      const result = (await desktop.cachedNarrations())[0] as { script: string; sourceCues: Array<any>; promptPreview: { imageCount: number } };
      if (sample === "scan") expect(result.promptPreview.imageCount).toBeGreaterThanOrEqual(1);
      const cues = result.sourceCues.filter(Boolean);
      expect(cues.length).toBeGreaterThan(0);
      if (sample === "scan") {
        expect(cues.every(cue => cue.rows?.every((r: {x:number;y:number;w:number;h:number}) =>
          r.w < 1 && r.h < 0.1 && r.x >= 0 && r.y >= 0))).toBe(true);
        console.log("Scan cue bands", cues.map(cue => [cue.rows[0].y, cue.rows.at(-1).y]));
        if (process.env.STORY_SCAN_EXPECT) expect(result.script).toMatch(new RegExp(process.env.STORY_SCAN_EXPECT));
        if (process.env.STORY_SCAN_TOP) expect(cues.some(cue =>
          Math.abs(cue.rows[0].y - Number(process.env.STORY_SCAN_TOP)) < 0.035)).toBe(true);
      } else {
        // On mixed pages a genuine native text anchor or a grounded OCR line can locate the sentence.
        const indexed=String((result.promptPreview as any).userPrompt || "");
        console.log("Text sample cue types",cues.map(c=>Object.keys(c)[0]),"indexed text",indexed.length);
        expect(cues.some(cue => typeof cue.text==="string" && cue.text.trim().length>2 ||
          Array.isArray(cue.rows) && cue.rows.length>0 && indexed.includes("段落索引") &&
          cue.rows.every((row:any)=>row.w>0 && row.h>0 && row.h<0.1))).toBe(true);
      }
    } finally {desktop.dispose();}
  });
}

// The footer crosses the old truncation limit, and the lower-right signal exists only in pixels.
for (const mode of ["text", "smart", "image"] as const) {
  test("sends the entire mixed-content PDF page in " + mode + " mode", async ({ page }) => {
    const live = Boolean(process.env.OLLAMA_TEST_URL);
    const desktop = await installDesktopFixture(page, {
      pdfPath: "tests/fixtures/mixed-page.pdf", live, storyteller: true, inputMode: mode,
      personaPrompt: "In English, give the survey station, closing reference, and the boxed signal exactly as printed, including its number. Begin with a short sentence naming the station.",
    });
    test.setTimeout(100_000);
    try {
      await page.goto("/");
      await page.getByRole("button", { name: "Import Books", exact: true }).click();
      await expect.poll(() => desktop.books().length).toBe(1);
      await page.getByText(String(desktop.books()[0].title), {exact: true}).filter({visible: true}).first().click();
      const start = Date.now();
      await title(page, "Storyteller Mode").click();
      await expect.poll(() => spoken(page), { timeout: 65000, intervals: [50] }).not.toEqual([]);
      const firstSpeechMs = Date.now() - start;
      await expect.poll(() => desktop.savedNarrations(), { timeout: 65000 }).toBe(1);
      const record = (await desktop.cachedNarrations())[0] as {script: string; promptPreview: { userPrompt: string; imageCount: number }};
      const prompt = record.promptPreview.userPrompt;
      expect(prompt).toContain("Copper Ridge");
      expect(prompt).toContain("BLUE HARBOR");
      for (let row = 1; row <= 42; row++) expect(prompt).toContain("Row " + String(row).padStart(2, "0"));
      expect(prompt).toContain("[19]");
      expect(record.promptPreview.imageCount).toBeGreaterThan(0);
      if (live) {
        console.log("Mixed page first speech", mode, firstSpeechMs, "ms", record.script);
        expect(record.script).toMatch(/Copper Ridge/i);
        expect(record.script).toMatch(/Blue Harbor/i);
        expect(record.script).toMatch(/Orchid[\s-]*73/i);
        if (process.env.STORY_FIRST_SPEECH_LIMIT_MS) {
          expect(firstSpeechMs).toBeLessThan(Number(process.env.STORY_FIRST_SPEECH_LIMIT_MS));
        }
      }
    } finally { desktop.dispose(); }
  });
}

test("read aloud keeps its original sequence unless automatic reading of the current page is enabled", async ({ page }) => {
  const desktop = await installDesktopFixture(page);
  try {
    await uploadAndOpen(page);
    await page.evaluate(() => {
      const synth = window.speechSynthesis;
      const speak = synth.speak.bind(synth);
      synth.speak = utterance => {
        Object.assign(window, {
          finishFixtureSpeech: () => utterance.dispatchEvent(new SpeechSynthesisEvent("end", { utterance })),
        });
        speak(utterance);
      };
    });
    const listen = page.getByRole("button", { name: "Text-to-Speech", exact: true });
    const follow = page.getByRole("switch", { name: "Automatically read current page" });
    const pageNumber = page.getByRole("textbox", { name: "Current PDF page" });
    await listen.click();
    await expect(follow).toHaveAttribute("aria-checked", "false");
    await expect.poll(() => spoken(page)).toEqual([firstPage]);
    await page.getByRole("button", { name: "Back to reading" }).click();
    await pageNumber.fill("3");
    await pageNumber.press("Enter");
    await renderedPdfPage(page, thirdPage);
    expect(await spoken(page)).toEqual([firstPage]);
    await page.evaluate(() => (window as unknown as { finishFixtureSpeech: () => void }).finishFixtureSpeech());
    await expect.poll(() => spoken(page)).toEqual([firstPage, secondPage]);
    await expect(pageNumber).toHaveValue("3");
    await listen.click();
    await follow.click();
    await expect(follow).toHaveAttribute("aria-checked", "true");
    await page.getByRole("button", { name: "Back to reading" }).click();
    await expect(pageNumber).toHaveValue("3");
    await pageNumber.fill("1");
    await pageNumber.press("Enter");
    await expect.poll(() => spoken(page)).toEqual([firstPage, secondPage, firstPage]);
  } finally {
    desktop.dispose();
  }
});

test("edits PDF pages, annotates a real canvas and exports a readable PDF copy",async({page})=>{
  test.setTimeout(85000);
  const desktop=await installDesktopFixture(page);
  try {
    await uploadAndOpen(page);
    const dock=page.locator("[data-pdf-tools]");
    const btn=(name:string)=>dock.getByRole("button",{name,exact:true});
    const number=dock.getByRole("textbox",{name:"Current PDF page"});
    await expect(number).toHaveValue("1");
    await number.fill("2");await number.press("Enter");await renderedPdfPage(page,secondPage);
    await btn("PDF tools").click();
    await dock.getByText("Customize quick tools").click();
    await dock.getByLabel("Search commands").fill("outline");
    await dock.getByLabel("Pin Outline and bookmarks").check();
    const side=await dock.getByRole("region",{name:"PDF tools"}).boundingBox();
    expect(side).toBeTruthy();
    await btn("Close tools").click();
    await expect(btn("Outline and bookmarks")).toBeVisible();
    await btn("PDF tools").click();
    await btn("Last").click();await expect(number).toHaveValue("3");
    await btn("Back").click();await expect(number).toHaveValue("2");
    await btn("Forward").click();await expect(number).toHaveValue("3");
    await btn("First").click();await renderedPdfPage(page,firstPage);
    const frame=page.frames().find(f=>f.url().startsWith("blob:") && f!==page.mainFrame() && f.url())!;
    const surface=frame.locator("svg[data-pdf-marks]");
    await expect(surface).toHaveCount(1);
    await frame.locator("canvas").first().evaluate(canvas=>canvas.dispatchEvent(new WheelEvent("wheel",{ctrlKey:true,deltaY:-120,bubbles:true,cancelable:true})));
    await expect(dock.getByRole("combobox",{name:"Zoom preset"})).not.toHaveValue("1");
    await dock.getByRole("combobox",{name:"Zoom preset"}).selectOption("1");
    for(const kind of ["Highlight","Underline","Strikeout","Rectangle","Pen","Ellipse","Line","Sticky note"]){
      await btn(kind).click();
      const box=await surface.boundingBox();
      expect(box).toBeTruthy();
      const x=box!.x+box!.width*.6,y=box!.y+box!.height*.2;
      await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+45,y+12,{steps:4});await page.mouse.up();
    }
    await dock.getByRole("textbox",{name:"Annotation text"}).fill("Test note");
    await dock.getByRole("textbox",{name:"Annotation text"}).press("Tab");
    await expect(dock.locator("select[aria-label='Find annotation'] option")).toHaveCount(9);
    await btn("Delete annotation").click();await btn("Undo").click();await btn("Redo").click();await btn("Undo").click();
    await dock.getByText("Edit and export a PDF copy").click();
    await dock.getByLabel("Page order and range").fill("1,3-2,1");
    await dock.getByLabel("Export rotation").selectOption("90");
    await dock.getByLabel("Document title").fill("Reordered copy");
    await btn("Save PDF copy").click();
    await expect.poll(()=>desktop.exportedPdf()?.subarray(0,5).toString()).toBe("%PDF-");
    const {PDFDocument,PDFName}=await import("../packages/app/node_modules/pdf-lib/cjs/index.js");
    const pdf=await PDFDocument.load(desktop.exportedPdf()!);
    expect(pdf.getPageCount()).toBe(4);expect(pdf.getTitle()).toBe("Reordered copy");
    expect(pdf.getPage(0).getRotation().angle).toBe(90);
    expect(pdf.getPage(0).node.Annots()?.size()).toBe(8);
    const annot=pdf.context.lookup(pdf.getPage(0).node.Annots()!.get(7)) as any;
    expect(annot.get(PDFName.of("Contents")).decodeText()).toBe("Test note");
    await dock.getByText("Knowledge notes (experimental)").click();
    await dock.getByLabel("Lookup term").fill("JVM");await btn("Local glossary").click();await expect(dock.getByText("JVM · 字节码")).toBeVisible();
  } finally {desktop.dispose();}
});

test("page edge clicks preserve location and a JavaScript example runs in the result window",async({page})=>{
 const desktop=await installDesktopFixture(page);
 try {
   await uploadAndOpen(page);
   const number=page.getByRole("textbox",{name:"Current PDF page"});
   for(const fraction of [.05,.95]){
     const surface=page.locator("foliate-view:visible").last();
     await expect(surface).toBeVisible();
     const bounds=(await surface.boundingBox())!;
     await page.mouse.click(bounds.x+bounds.width*fraction,bounds.y+bounds.height*.45);
     await page.waitForTimeout(350);
     await expect(number).toHaveValue("1");
   }
   await page.getByRole("button",{name:"Agent",exact:true}).click();
   await page.getByLabel("本页代码").fill("console.log(6*7)");
   await page.getByRole("button",{name:"运行 JavaScript"}).click();
   await expect(page.getByRole("log")).toContainText("42");
   await page.getByLabel("本页代码").fill("while(true){}");
   await page.getByRole("button",{name:"运行 JavaScript"}).click();
   await expect(page.getByRole("log")).toContainText(/interrupted|超时/i);
 }finally{desktop.dispose();}
});

test("applies live OCR boxes to a scanned page and persists the layer across reopening",async({page})=>{
 test.skip(!process.env.READER_TEST_OCR||!process.env.STORY_SCAN_PDF,"Requires local scan and 126 OCR");
 test.setTimeout(90000);
 const fixture=await installDesktopFixture(page,{pdfPath:process.env.STORY_SCAN_PDF});
 try{
 await page.addInitScript(()=>localStorage.setItem("background-ocr-options",JSON.stringify({state:{enabled:true,engine:"service",url:"http://127.0.0.1:5088/ocr",grid:2,absorb:true,delay:250},version:0})));
 await page.goto("/");await page.getByRole("button",{name:"Import Books",exact:true}).click();
 await expect.poll(()=>fixture.books().length).toBe(1);const name=String(fixture.books()[0].title);
 await page.getByText(name,{exact:true}).filter({visible:true}).first().click();
 const count=async()=>{for(const f of page.frames()){const n=await f.locator("text[data-ocr-line]").count();if(n>0)return n;}return 0;};
 await expect.poll(count,{timeout:60000}).toBeGreaterThan(8);
 const boxes=await page.evaluate(async()=>{const db=await new Promise<IDBDatabase>(resolve=>{const r=indexedDB.open("pdf-page-ocr");r.onsuccess=()=>resolve(r.result);});return new Promise<any[]>(resolve=>{const r=db.transaction("pages").objectStore("pages").getAll();r.onsuccess=()=>{db.close();resolve(r.result);};});});
 expect(boxes.some(j=>j.state==="done"&&j.lines.every((l:any)=>l.x>=0&&l.w>0&&l.y>=0&&l.h>0))).toBe(true);
 await page.reload();
 const current=page.getByRole("textbox",{name:"Current PDF page"});
 const card=page.getByText(name,{exact:true}).filter({visible:true}).first();
 await expect(current.or(card).first()).toBeVisible();if(!(await current.isVisible()))await card.click();

 await expect.poll(count,{timeout:30000}).toBeGreaterThan(8);
 }finally{fixture.dispose();}
});

test("search opens matching passages and selects the exact hit on another PDF page", async ({page}) => {
  const desktop=await installDesktopFixture(page);
  try {
    await uploadAndOpen(page);
    await page.frames().find(f=>f.url().startsWith("blob:"))!.locator("body").press("Control+f");
    const input=page.getByRole("textbox",{name:"Search in book..."});
    await input.fill("the");
    const results=page.getByRole("region",{name:"Search results"});
    const target=results.getByRole("button").filter({hasText:"Page 2"}).first();
    await expect(target.locator("mark")).toHaveText(/the/i);
    await target.click();
    await renderedPdfPage(page,secondPage);
    await expect.poll(async()=> {
      for (const frame of page.frames()) if (await frame.evaluate(()=>CSS.highlights?.has("reader-match")).catch(()=>false)) return true;
      return false;
    }).toBe(true);
    await input.fill("lighthouse"); await input.fill("nothing-matches-this");
    await expect(results).toContainText("No matches");
    await expect(results.locator("mark")).toHaveCount(0);
    await input.press("Escape"); await expect(results).toHaveCount(0);
  } finally { desktop.dispose(); }
});

test("OCR text markup covers both complete selected lines and keeps their separate extents", async ({ page }) => {
  const desktop = await installDesktopFixture(page);
  try {
    await uploadAndOpen(page);
    const frame = page.frames().find(item => item.url().startsWith("blob:"))!;
    const surface = frame.locator("svg[data-pdf-marks]");
    await surface.evaluate(svg => {
      for (const [x, y, width, text] of [[0.12, 0.3, 0.7, "Wide OCR line"], [0.08, 0.36, 0.4, "Follows here"]] as const) {
        const line = document.createElementNS("http://www.w3.org/2000/svg", "text");
        line.setAttribute("data-ocr-line", [x, y, width, 0.025].join(","));
        line.setAttribute("x", String(x * 1000));
        line.setAttribute("y", String(y * 1000 + 21));
        line.setAttribute("font-size", "25");
        line.setAttribute("textLength", String(width * 1000));
        line.setAttribute("lengthAdjust", "spacingAndGlyphs");
        line.textContent = text;
        svg.appendChild(line);
      }
    });
    const menu = page.locator("[data-selection-popover]");
    for (const [label, kind, shape] of [["Highlight", "highlight", "rect"], ["Underline", "underline", "line"], ["Strikeout", "strike", "line"]]) {
      await surface.evaluate(svg => {
        const [first, last] = Array.from(svg.querySelectorAll("[data-ocr-line]"));
        const range = document.createRange();
        range.setStart(first.firstChild!, 0);
        range.setEnd(last.firstChild!, last.textContent!.length);
        const selection = document.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        last.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, isPrimary: true }));
      });
      await menu.getByRole("button", { name: label, exact: true }).click();
      const shapes = frame.locator(`[data-text-annotation=${kind}] ${shape}`);
      await expect(shapes).toHaveCount(2);
      const spans = await shapes.evaluateAll(nodes => nodes.map(node => {
        const x = Number(node.getAttribute(node.tagName === "rect" ? "x" : "x1"));
        return [x, node.tagName === "rect" ? x + Number(node.getAttribute("width")) : Number(node.getAttribute("x2"))];
      }));
      expect(spans.map(span => span.map(Math.round))).toEqual([[120, 820], [80, 480]]);
    }
  } finally {
    desktop.dispose();
  }
});

test("selected PDF passages keep per-line markup, customized shortcuts and exported geometry", async ({page}) => {
  const desktop=await installDesktopFixture(page,{pdfPath:"tests/fixtures/mixed-page.pdf"});
  try {
    await page.goto("/");
    await page.getByRole("button",{name:"Import Books",exact:true}).click();
    await expect.poll(()=>desktop.books().length).toBe(1);
    const book=String(desktop.books()[0].title);
    await page.getByText(book,{exact:true}).filter({visible:true}).first().click();
    const dock=page.locator("[data-pdf-tools]"), btn=(name:string)=>dock.getByRole("button",{name,exact:true});
    await btn("PDF tools").click();
    await btn("Customize shortcuts").click();
    const dialog=page.getByRole("dialog"), row=dialog.locator('[data-shortcut=underline]');
    await row.getByRole("button",{name:"Add shortcut"}).click();
    await page.keyboard.press("Control+f");
    await expect(dialog.getByRole("status")).toContainText("assigned to Search document");
    await page.keyboard.press("Control+Alt+u");
    await expect(row.getByRole("button",{name:"Remove Ctrl+Alt+U"})).toBeVisible();
    await page.keyboard.press("Escape"); await expect(dialog).toHaveCount(0);
    await btn("Close tools").click();
    async function selectLines() {
      const frame=page.frames().find(f=>f.url().startsWith("blob:"))!;
      await frame.locator(".textLayer span").first().waitFor();
      await frame.evaluate(()=>{
        const spans=Array.from(document.querySelectorAll(".textLayer span")).filter(s=>s.firstChild?.nodeType===3 && s.textContent?.trim());
        const range=document.createRange();
        range.setStart(spans[0].firstChild!,2);
        range.setEnd(spans[3].firstChild!,5);
        const sel=document.getSelection()!; sel.removeAllRanges();sel.addRange(range);
        spans[3].dispatchEvent(new PointerEvent("pointerup",{bubbles:true,button:0,isPrimary:true}));
      });
      await expect(page.locator("[data-selection-popover]").getByRole("button", { name: "Highlight", exact: true })).toBeEnabled();
      return frame;
    }
    let frame=await selectLines();
    await page.locator("[data-selection-popover]").getByRole("button", { name: "Highlight", exact: true }).click();
    const lines=frame.locator('[data-text-annotation=highlight] rect');
    await expect.poll(()=>lines.count()).toBeGreaterThanOrEqual(3);
    await selectLines(); await frame.locator("body").press("Control+Alt+u");
    await expect.poll(() => frame.locator('[data-text-annotation=underline] line').count()).toBeGreaterThanOrEqual(3);
    await selectLines(); await page.locator("[data-selection-popover]").getByRole("button", { name: "Note", exact: true }).click();
    const note=dock.getByRole("textbox",{name:"Annotation text"});await note.fill("Read this again");await note.press("Tab");
    await dock.getByText("Edit and export a PDF copy").click();await btn("Save PDF copy").click();
    await expect.poll(()=>desktop.exportedPdf()?.subarray(0,5).toString()).toBe("%PDF-");
    const {PDFDocument,PDFName}=await import("../packages/app/node_modules/pdf-lib/cjs/index.js");
    const pdf=await PDFDocument.load(desktop.exportedPdf()!);
    const annots=pdf.getPage(0).node.Annots()!;
    expect(annots.size()).toBe(3);
    for(const i of [0,1]){
      const mark=pdf.context.lookup(annots.get(i)) as any;
      expect(mark.get(PDFName.of("QuadPoints")).size()).toBeGreaterThanOrEqual(24);
      expect(mark.get(PDFName.of("Contents")).decodeText().length).toBeGreaterThan(12);
    }
    await page.reload();
    if (!await dock.isVisible()) await page.getByText(book,{exact:true}).filter({visible:true}).first().click();
    await expect.poll(async()=>{for(const f of page.frames()) if(await f.locator('[data-text-annotation=highlight]').count()) return true;return false;}).toBe(true);
    frame=await selectLines(); await frame.locator("body").press("Control+Alt+u");
    await expect(frame.locator('[data-text-annotation=underline]')).toHaveCount(2);
  } finally {desktop.dispose();}
});

test("autonomous reading records page evidence, rejected steps, artifacts and repeat visits",async({page})=>{
  const desktop=await installDesktopFixture(page);
  try{
    await page.addInitScript(()=>localStorage.setItem("reading-agent-preferences",JSON.stringify({state:{
      automatic:true,dwellMs:100,maxActions:2,provider:"codex",referenceCards:true},version:0})));
    await uploadAndOpen(page);
    await page.getByRole("button",{name:/^Agent/}).click();
    const ledger=page.getByRole("region",{name:"执行记录"});
    const completed=ledger.locator('[data-agent-status=completed]').first();
    await completed.locator("summary").first().click();
    await expect(completed).toContainText("silver key");
    await expect(completed).toContainText("忽略步骤");
    await expect(completed).toContainText("fixture-artifact");
    await expect(completed).toContainText("gpt-6-luna");
    await page.keyboard.press("Escape");
    const entry=page.getByRole("textbox",{name:"Current PDF page"});
    await entry.fill("2");await entry.press("Enter");await renderedPdfPage(page,secondPage);
    await page.getByRole("button",{name:/^Agent/}).click();
    await expect(ledger.locator('[data-agent-status=skipped]')).toHaveCount(1);
    await page.keyboard.press("Escape");
    await entry.fill("1");await entry.press("Enter");await renderedPdfPage(page,firstPage);
    await page.getByRole("button",{name:/^Agent/}).click();
    await expect(ledger.locator('[data-agent-status=completed]')).toHaveCount(1);
    await expect(ledger.locator('[data-agent-status=skipped]')).toHaveCount(1);
  }finally{desktop.dispose();}
});

test("agent and OCR settings remain navigable on narrow and wide screens", async ({page}, info)=>{
  const fixture=await installDesktopFixture(page);
  try {
    await page.goto("/");
    await page.locator("#tour-settings").click();
    const dialog=page.getByRole("dialog");
    for(const width of [1100,430]){
      await page.setViewportSize({width,height:800});
      for(const name of ["Agent","OCR"]){
        await dialog.getByRole("button",{name,exact:true}).click();
        await expect(dialog).toBeVisible();
        expect(await dialog.evaluate(el=>el.scrollWidth <= el.clientWidth+1)).toBe(true);
        await dialog.screenshot({path:info.outputPath(name+"-"+width+".png")});
      }
    }
  } finally {fixture.dispose();}
});

test("storyteller guide remembers its chapter and can be replayed at phone width", async ({page}) => {
  const desktop = await installDesktopFixture(page, {storyteller:true});
  try {
    await uploadAndOpen(page);
    await title(page, "Storyteller Mode").click();
    await page.getByRole("button",{name:"Storyteller guide"}).click();
    const dialog=page.getByRole("dialog",{name:"Storyteller guide"});
    await expect(dialog.getByRole("heading",{name:"Your first page"})).toBeVisible();
    await dialog.getByRole("button",{name:"Next",exact:true}).click();
    await dialog.getByRole("button",{name:"Continue later"}).click();
    await page.setViewportSize({width:390,height:844});
    await page.getByRole("button",{name:"Storyteller guide"}).click();
    await expect(dialog.getByRole("heading",{name:"Sentences and pages"})).toBeVisible();
    await dialog.getByRole("combobox").selectOption("10");
    const bounds=await dialog.boundingBox();
    expect(bounds!.width).toBeLessThanOrEqual(390);
    await dialog.getByRole("button",{name:"Finish"}).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button",{name:"Storyteller guide"}).click();
    await expect(dialog.getByRole("heading",{name:"Your first page"})).toBeVisible();
  } finally {desktop.dispose();}
});

test("plays actual GPU audio through the reader and storyteller", async ({page})=>{
  test.skip(!process.env.READER_TEST_GPU,"Requires the LAN GPU speech service");
  const fixture=await installDesktopFixture(page,{storyteller:true,gpuSpeech:true});
  try{
    await uploadAndOpen(page);
    const audio=()=>page.evaluate(()=>(window as any).__gpuPlayback as number[][]);
    await title(page,"Text-to-Speech").click();
    await expect.poll(async()=> (await audio()).some(([seconds,hz])=>seconds>0.2 && hz>=22050),{timeout:30000}).toBe(true);
    await page.getByRole("button",{name:"Stop",exact:true}).click();
    await page.getByRole("button",{name:"Back to reading",exact:true}).click();
    const before=(await audio()).length;
    await title(page,"Storyteller Mode").click();
    await expect.poll(async()=>(await audio()).length,{timeout:30000}).toBeGreaterThan(before);
    await expect.poll(()=>fixture.savedNarrations()).toBe(1);
  } finally {fixture.dispose();}
});

test("cached speech recovers at the same page after a suspended GPU output and turns exactly once", async ({page}) => {
  test.skip(!process.env.READER_TEST_GPU, "Requires the LAN speech service");
  test.setTimeout(75_000);
  const desktop = await installDesktopFixture(page, {storyteller: true, gpuSpeech: true});
  try {
    await uploadAndOpen(page);
    const panel = page.locator("[data-story-panel]");
    const status = panel.locator("[data-story-status]");
    await title(page, "Storyteller Mode").click();
    await expect(status).toHaveAttribute("data-audio-phase", "playing");
    await panel.getByRole("button", {name: "Next Page", exact: true}).click();
    await expect.poll(desktop.savedNarrations).toBe(2);
    await page.evaluate(() => {
      const NativeContext = window.AudioContext;
      class SuspendedOutput extends NativeContext {
        constructor(options?: AudioContextOptions) {
          super(options);
          void super.suspend();
        }
        override resume() { return new Promise<void>(() => {}); }
      }
      window.AudioContext = SuspendedOutput;
      Object.assign(window, {restoreAudioDevice: () => { window.AudioContext = NativeContext; }});
    });
    await panel.getByRole("button", {name: "Previous Page", exact: true}).click();
    await expect(panel.getByText("Cached", {exact: true})).toBeVisible();
    await expect(status).toHaveAttribute("data-story-status", "paused", {timeout: 16000});
    await expect(status).toHaveAttribute("data-audio-phase", "error");
    await expect(panel).toContainText("1 / 3");
    const generated = desktop.storyRequests.length;
    await page.evaluate(() => (window as Window & {restoreAudioDevice(): void}).restoreAudioDevice());
    await panel.getByRole("button", {name: "Play", exact: true}).click();
    await expect(status).toHaveAttribute("data-audio-phase", "playing");
    await expect(panel).toContainText("2 / 3", {timeout: 12000});
    expect(desktop.storyRequests.length).toBe(generated);
    await title(page, "Inspect Prompt").click();
    await page.getByText("Recent playback for this book").click();
    const evidence = page.getByRole("dialog");
    await expect(evidence).toContainText("Cached script");
    await expect(evidence).toContainText("Audio completed");
    await expect(evidence).toContainText(/stalled|closed/i);
  } finally { desktop.dispose(); }
});

test("Chinese storyteller badge stays on one line at tablet and phone widths", async ({ page }) => {
  const fixture = await installDesktopFixture(page, { storyteller: true });
  try {
    await page.addInitScript(() => localStorage.setItem("app-lang", "zh"));
    await page.goto("/");
    await page.getByRole("button", { name: "导入书籍", exact: true }).click();
    await page.getByText(pdfTitle, { exact: true }).filter({ visible: true }).first().click();
    await renderedPdfPage(page, firstPage);
    await title(page, "说书").click();

    const badge = page.locator("[data-story-panel]").getByText("说书", { exact: true });
    for (const width of [768, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(badge).toBeInViewport({ ratio: 1 });
      const lines = await badge.evaluate(element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getClientRects().length;
      });
      expect(lines).toBe(1);
    }
  } finally {
    fixture.dispose();
  }
});

test("subtitle height can be dragged in both directions and is restored when reopened", async ({ page }) => {
  const desktop = await installDesktopFixture(page, { storyteller: true });
  try {
    await page.setViewportSize({ width: 1480, height: 920 });
    await uploadAndOpen(page);
    await title(page, "Storyteller Mode").click();
    const card = page.locator("[data-subtitle-card]");
    const grip = card.getByRole("button", { name: "Resize subtitles" });
    const dimensions = async () => (await card.boundingBox())!;
    const drag = async (delta: number) => {
      const box = (await grip.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + delta, { steps: 6 });
      await page.mouse.up();
    };
    await expect(grip).toBeVisible();
    const before = await dimensions();
    await drag(-160);
    const expanded = await dimensions();
    expect(expanded.height).toBeGreaterThan(before.height + 130);
    expect(expanded.width).toBe(before.width);
    expect(Math.abs(expanded.y + expanded.height - before.y - before.height)).toBeLessThan(3);

    await drag(75);
    const resized = await dimensions();
    expect(resized.height).toBeLessThan(expanded.height - 65);
    expect(resized.height).toBeGreaterThan(before.height + 60);
    await title(page, "Storyteller Mode").click();
    await expect(grip).toBeHidden();
    await title(page, "Storyteller Mode").click();
    await expect(grip).toBeVisible();
    expect(Math.abs((await dimensions()).height - resized.height)).toBeLessThan(3);
  } finally { desktop.dispose(); }
});

test("subtitle layout rescales without changing type or PDF zoom and cache actions work on collapsed entries", async ({ page }) => {
  const desktop = await installDesktopFixture(page, { storyteller:true });
  try {
    await page.setViewportSize({width:1480,height:920});
    await uploadAndOpen(page);
    await title(page,"Storyteller Mode").click();
    await expect.poll(desktop.savedNarrations).toBe(1);
    const card = page.locator("[data-subtitle-card]");
    const width = (await card.boundingBox())!.width;
    const font = () => card.locator("[data-subtitle-text]").first().evaluate(e=>getComputedStyle(e).fontSize);
    const initialFont = await font();
    const pageWidth = () => page.frames().find(f=>f.url().startsWith("blob:"))!.locator("canvas").first().evaluate(e=>e.getBoundingClientRect().width);
    const initialPageWidth = await pageWidth();
    await card.hover(); await page.keyboard.down("Control"); await page.mouse.wheel(0,-100); await page.keyboard.up("Control");
    await expect.poll(async() => (await card.boundingBox())!.width).toBeGreaterThan(width);
    expect(await font()).toBe(initialFont); expect(await pageWidth()).toBe(initialPageWidth);
    await title(page,"Storyteller Settings").click();
    for (const name of ["First person","Second person"]) {
      const button = page.getByRole("button",{name,exact:true});
      await button.click(); await expect(button).toHaveAttribute("aria-pressed","true");
    }
    await page.keyboard.press("Escape");
    await page.locator("[data-story-panel]").getByRole("button", {name: "Replay Page", exact: true}).click();
    await expect.poll(desktop.savedNarrations).toBe(2);
    await card.getByRole("button",{name:/缓存|Cache/i}).first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button",{name:/删除此版本/})).toHaveCount(2);
    await dialog.getByRole("button",{name:/删除此版本/}).first().click();
    await expect(dialog.getByRole("button",{name:/删除此版本/})).toHaveCount(1);
    await dialog.getByRole("button",{name:"清除本书全部缓存"}).click();
    await expect.poll(desktop.savedNarrations).toBe(0);
  } finally {desktop.dispose();}
});

for (const inputMode of ["text","smart","image"] as const) {
  test("reading Agent shares storyteller source "+inputMode, async ({ page }) => {
    const desktop = await installDesktopFixture(page,{storyteller:true,inputMode});
    try {
      await page.addInitScript(()=>localStorage.setItem("reading-agent-preferences",JSON.stringify({state:{automatic:true,provider:"codex",dwellMs:100,maxActions:1},version:0})));
      await uploadAndOpen(page);
      await page.getByRole("button",{name:/^Agent/}).click();
      const run = page.locator('[data-agent-status=completed]').first();
      await run.locator("summary").first().click();
      await expect(run).toContainText({text:"纯文字",smart:"智能识图",image:"PDF 截图"}[inputMode]);
      await expect(run).toContainText("silver key");
      if(inputMode==="image") await expect(run).toContainText(/[1-9]\d* 张图片/);
    } finally {desktop.dispose();}
  });
}
