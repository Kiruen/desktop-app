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

for (const sample of ["text", "scan"] as const) {
  test("grounds speech in a supplied " + sample + " PDF sample", async ({ page }) => {
    const pdfPath = process.env[sample === "scan" ? "STORY_SCAN_PDF" : "STORY_TEXT_PDF"];
    test.skip(!pdfPath || !process.env.OLLAMA_TEST_URL, "Requires local sample PDF and Ollama");
    test.setTimeout(120000);
    const desktop = await installDesktopFixture(page, { storyteller: true, live: true, pdfPath,
      inputMode: "smart", personaPrompt: sample === "scan" ? process.env.STORY_SCAN_INSTRUCTION : undefined });
    try {
      await page.goto("/");
      await page.getByRole("button", {name: "Import PDF", exact: true}).click();
      await expect.poll(() => desktop.books().length).toBe(1);
      const name = String(desktop.books()[0].title);
      await page.getByText(name, {exact:true}).filter({visible:true}).first().click();
      await title(page, "Storyteller Mode").click();
      await expect.poll(() => desktop.savedNarrations(), {timeout: 75000}).toBe(1);
      const result = desktop.cachedNarrations()[0] as { script: string; sourceCues: Array<any>; promptPreview: { imageCount: number } };
      expect(result.promptPreview.imageCount).toBe(sample === "scan" ? 1 : 0);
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
        expect(cues.some(cue => cue.text)).toBe(true);
      }
    } finally {desktop.dispose();}
  });
}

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
   await expect(page.getByRole("log")).toHaveText("42");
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
 await page.goto("/");await page.getByRole("button",{name:"Import PDF",exact:true}).click();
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
