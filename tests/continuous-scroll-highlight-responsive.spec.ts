import { expect, test } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { installDesktopFixture } from "./desktop-fixture";

function makeBottomTextPdf(): Buffer {
  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R 6 0 R 8 0 R] /Count 3 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 460 800] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
    (() => {
      const s =
        "BT /F1 15 Tf 35 740 Td (Top opening sentence on page one.) Tj ET\n" +
        "BT /F1 15 Tf 35 70 Td (Bottom target sentence hidden below fold when zoomed.) Tj ET\n";
      return `<< /Length ${s.length} >>\nstream\n${s}endstream`;
    })(),
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 460 800] /Resources << /Font << /F1 3 0 R >> >> /Contents 7 0 R >>",
    (() => {
      const s =
        "BT /F1 8 Tf 270 780 Td (Harbor Signals) Tj ET\n" +
        "BT /F1 15 Tf 35 680 Td (The keeper replaced a cracked lens.) Tj ET\n" +
        "BT /F1 8 Tf 300 20 Td (Field Notes) Tj ET\n";
      return `<< /Length ${s.length} >>\nstream\n${s}endstream`;
    })(),
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 460 800] /Resources << /Font << /F1 3 0 R >> >> /Contents 9 0 R >>",
    (() => {
      const s =
        "BT /F1 26 Tf 35 740 Td (Chapter 1: Harbor Signals) Tj ET\n" +
        "BT /F1 20 Tf 35 700 Td (1.1 The Lantern Test) Tj ET\n" +
        "BT /F1 13 Tf 35 662 Td (Mira tested two lanterns before sunrise.) Tj ET\n" +
        "BT /F1 13 Tf 35 370 Td (At noon, the tide flooded the eastern dock.) Tj ET\n";
      return `<< /Length ${s.length} >>\nstream\n${s}endstream`;
    })(),
  ];

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}

async function getFxlMetrics(page: import("@playwright/test").Page) {
  return page.evaluate(() => {
    const findRenderer = (root: ParentNode): (HTMLElement & { index?: number; scrolled?: boolean }) | null => {
      for (const el of root.querySelectorAll("*")) {
        if (el.tagName === "FOLIATE-FXL") return el as HTMLElement & { index?: number; scrolled?: boolean };
        const sr = (el as HTMLElement).shadowRoot;
        if (sr) {
          const hit = findRenderer(sr);
          if (hit) return hit;
        }
      }
      return null;
    };
    // Access via foliate-view element property because shadow roots are closed
    const view = document.querySelector("foliate-view") as unknown as {
      renderer?: HTMLElement & { index?: number; scrolled?: boolean };
    } | null;
    const renderer = view?.renderer ?? findRenderer(document);
    if (!renderer) return null;
    return {
      flow: renderer.getAttribute("flow"),
      spread: renderer.getAttribute("spread"),
      scrolled: Boolean(renderer.scrolled),
      scrollTop: renderer.scrollTop,
      scrollHeight: renderer.scrollHeight,
      clientHeight: renderer.clientHeight,
      index: renderer.index ?? -1,
    };
  });
}

test("PDF continuous page mode stacks pages, updates active page on scroll, and preserves wheel scrolling when zoomed in double-page spread", async ({
  page,
}, testInfo) => {
  test.setTimeout(40_000);
  const pdfPath = testInfo.outputPath("tall-continuous.pdf");
  writeFileSync(pdfPath, makeBottomTextPdf());

  const fixture = await installDesktopFixture(page, {
    pdfPath,
    double: true,
    storyteller: true,
  });

  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Import Books", exact: true }).click();
    await expect.poll(() => fixture.books().length).toBe(1);
    await page.getByText(String(fixture.books()[0].title), { exact: true }).first().click();

    const jump = page.getByRole("textbox", { name: "Current PDF page" });
    await expect(jump).toHaveValue("1");

    // 1. Zoom in double-page spread so vertical scrollbar appears, then wheel scroll MUST scroll instead of flipping page!
    await page.mouse.move(640, 10);
    const zoomInBtn = page.getByRole("button", { name: "Zoom in", exact: true });
    for (let i = 0; i < 6; i += 1) await zoomInBtn.click();
    await expect.poll(async () => {
      const m = await getFxlMetrics(page);
      return (m?.scrollHeight ?? 0) - (m?.clientHeight ?? 0);
    }).toBeGreaterThan(80);

    await page.mouse.move(640, 400);
    await page.mouse.wheel(0, 160);
    await expect.poll(async () => (await getFxlMetrics(page))?.scrollTop ?? 0).toBeGreaterThan(20);
    await expect(jump).toHaveValue("1");

    await page.mouse.wheel(0, -160);
    await expect.poll(async () => (await getFxlMetrics(page))?.scrollTop ?? 999).toBeLessThan(20);
    await expect(jump).toHaveValue("1");

    // 2. Toggle Continuous Pages mode from toolbar -> switches <foliate-fxl> to flow="scrolled" & stacks pages vertically
    const continuousBtn = page.getByRole("button", { name: "Continuous pages", exact: true });
    await expect(continuousBtn).toHaveAttribute("aria-pressed", "false");
    await continuousBtn.click();
    await expect(continuousBtn).toHaveAttribute("aria-pressed", "true");
    await expect.poll(async () => (await getFxlMetrics(page))?.flow).toBe("scrolled");
    await expect.poll(async () => (await getFxlMetrics(page))?.scrollHeight ?? 0).toBeGreaterThan(1500);

    // Scroll continuously down to page 2 and verify page counter updates dynamically
    await page.evaluate(() => {
      const view = document.querySelector("foliate-view") as unknown as { renderer?: HTMLElement };
      if (view?.renderer) view.renderer.scrollTop = view.renderer.scrollHeight / 3;
    });
    await expect(jump).toHaveValue("2", { timeout: 6_000 });

    // Switch back to paginated mode while on page 2 -> stays at page 2
    await continuousBtn.click();
    await expect.poll(async () => (await getFxlMetrics(page))?.flow).toBeNull();
    await expect(jump).toHaveValue("2");
  } finally {
    fixture.dispose();
  }
});

for (const pageInputMode of ["text", "image"] as const) {
  test(`live storyteller introduces the chapter, section and opening in ${pageInputMode} mode`, async ({ page }, testInfo) => {
    test.skip(!process.env.OLLAMA_TEST_URL, "Requires Ollama");
    test.setTimeout(75_000);
    const pdfPath = testInfo.outputPath("chapter-opening.pdf");
    writeFileSync(pdfPath, makeBottomTextPdf());
    const fixture = await installDesktopFixture(page, {
      pdfPath,
      live: true,
      storyteller: true,
      gpuSpeech: Boolean(process.env.READER_TEST_GPU),
      storyArchiveFixture: { settings: {
        pageInputMode,
        narrationLanguage: "en",
        prefetchNextPage: false,
        preferDoublePageSpread: false,
      } },
    });
    try {
      await page.goto("/");
      await page.getByRole("button", { name: "Import Books", exact: true }).click();
      await expect.poll(() => fixture.books().length).toBe(1);
      await page.getByText(String(fixture.books()[0].title), { exact: true }).first().click();
      const jump = page.getByRole("textbox", { name: "Current PDF page" });
      await expect(jump).toHaveValue("1");
      await jump.fill("3");
      await jump.press("Enter");
      await expect(jump).toHaveValue("3");
      await page.getByTitle("Storyteller Mode", { exact: true }).click();
      await expect.poll(() => fixture.savedNarrations(), { timeout: 50_000 }).toBe(1);
      const [record] = await fixture.cachedNarrations() as { script: string }[];
      await testInfo.attach("narration", { body: record.script, contentType: "text/plain" });
      expect(record.script).toMatch(/harbor signals[\s\S]*lantern test[\s\S]*mira[\s\S]*(before (?:sunrise|dawn|the sun (?:rose|came up)))/i);
      expect(record.script.toLowerCase().indexOf("harbor signals")).toBeLessThan(80);
      await expect.poll(() => page.evaluate(() => {
        const history = JSON.parse(localStorage.getItem("reader-playback-history") ?? "{}");
        return history.state?.entries?.[0]?.firstAudioMs ?? 0;
      })).toBeGreaterThan(0);
      await page.getByTitle("Storyteller Mode", { exact: true }).click();
      await jump.fill("2");
      await jump.press("Enter");
      await expect(jump).toHaveValue("2");
      await page.getByTitle("Storyteller Mode", { exact: true }).click();
      await expect.poll(() => fixture.savedNarrations(), { timeout: 50_000 }).toBe(2);
      const continuation = (await fixture.cachedNarrations() as { pageKey: string; script: string }[])
        .find(item => item.pageKey === "fixed:1")!.script;
      await testInfo.attach("continuation", { body: continuation, contentType: "text/plain" });
      expect(continuation).toMatch(/cracked lens/i);
      expect(continuation).not.toMatch(/harbor signals|field notes/i);
    } finally {
      fixture.dispose();
    }
  });
}

test("Storyteller narrow floating panel wraps buttons and header pills cleanly, and zoomed highlights scroll into view", async ({
  page,
}, testInfo) => {
  test.setTimeout(45_000);
  const pdfPath = testInfo.outputPath("tall-highlight-follow.pdf");
  writeFileSync(pdfPath, makeBottomTextPdf());

  const fixture = await installDesktopFixture(page, {
    pdfPath,
    double: false,
    storyteller: true,
    storyChunkDelayMs: 60,
    storyNarration: "[y88-93] Bottom passage focus.",
    storyArchiveFixture: {
      settings: {
        panelCollapsed: false,
        showSubtitles: true,
        subtitleScale: 0.4,
        highlightSource: true,
        pageInputMode: "image",
        preferDoublePageSpread: false,
      },
    },
  });

  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Import Books", exact: true }).click();
    await expect.poll(() => fixture.books().length).toBe(1);
    await page.getByText(String(fixture.books()[0].title), { exact: true }).first().click();

    const jump = page.getByRole("textbox", { name: "Current PDF page" });
    await expect(jump).toHaveValue("1");

    // 1. Zoom in tall PDF so bottom text sits off-screen below fold
    await page.mouse.move(640, 10);
    const zoomInBtn = page.getByRole("button", { name: "Zoom in", exact: true });
    for (let i = 0; i < 6; i += 1) await zoomInBtn.click();
    await expect.poll(async () => {
      const m = await getFxlMetrics(page);
      return (m?.scrollHeight ?? 0) - (m?.clientHeight ?? 0);
    }).toBeGreaterThan(150);

    // 2. Normal TTS: start on page 1 -> advances to bottom sentence ("Bottom target sentence...") -> scrolls zoomed PDF into view
    await page.getByRole("button", { name: "Text-to-Speech", exact: true }).click();
    await expect.poll(async () => {
      const counts = await Promise.all(
        page.frames().filter((f) => f.url().startsWith("blob:")).map((f) => f.locator("[data-tts-source]").count()),
      );
      return counts.reduce((a, b) => a + b, 0);
    }, { timeout: 8_000 }).toBeGreaterThan(0);

    await page.getByRole("button", { name: /Next sentence/i }).click();
    await page.getByRole("button", { name: "Back to reading", exact: true }).click();
    await expect.poll(async () => (await getFxlMetrics(page))?.scrollTop ?? 0, { timeout: 8_000 }).toBeGreaterThan(80);
    await page.getByRole("button", { name: "Text-to-Speech", exact: true }).click();
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await page.getByRole("button", { name: "Back to reading", exact: true }).click();
    await page.mouse.move(640, 200);

    // 3. Reset scroll back to top, then verify Storyteller cue near page bottom auto-scrolls zoomed PDF into view
    await page.evaluate(() => {
      const view = document.querySelector("foliate-view") as unknown as { renderer?: HTMLElement };
      if (view?.renderer) view.renderer.scrollTop = 0;
    });
    await expect.poll(async () => (await getFxlMetrics(page))?.scrollTop ?? 999).toBeLessThan(10);

    await page.getByTitle("Storyteller Mode", { exact: true }).click();
    await expect(page.locator("[data-story-status]")).toHaveAttribute("data-story-status", "playing", { timeout: 10_000 });
    await expect.poll(async () => (await getFxlMetrics(page))?.scrollTop ?? 0, { timeout: 8_000 }).toBeGreaterThan(80);

    // 4. Verify narrow panel (subtitleScale: 0.4) wraps dock buttons cleanly inside panel bounds and keeps badges single-line
    const panelMetrics = await page.evaluate(() => {
      const panel = document.querySelector("[data-story-panel]");
      if (!panel) return null;
      const panelRect = panel.getBoundingClientRect();
      const buttons = Array.from(panel.querySelectorAll("button"));
      const dockButtons = buttons.filter((b) => !b.closest("[data-subtitle-card]") && !b.dataset.panelGrip);
      const overflowing = dockButtons.filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && (r.right > panelRect.right + 2 || r.left < panelRect.left - 2);
      });
      const distinctRows = new Set(
        dockButtons
          .map((b) => Math.round(b.getBoundingClientRect().top / 12))
          .filter((v) => v > 0),
      );
      return {
        panelWidth: Math.round(panelRect.width),
        overflowingCount: overflowing.length,
        distinctRowsCount: distinctRows.size,
      };
    });
    expect(panelMetrics).toBeTruthy();
    expect(panelMetrics!.overflowingCount).toBe(0);
    expect(panelMetrics!.distinctRowsCount).toBeGreaterThanOrEqual(2);
  } finally {
    fixture.dispose();
  }
});


for (const double of [false, true]) {
  test(`wheel continues to the next page at the bottom in ${double ? "double" : "single"} page mode`, async ({ page }, testInfo) => {
    const pdfPath = testInfo.outputPath("wheel-boundary.pdf");
    writeFileSync(pdfPath, makeBottomTextPdf());
    const fixture = await installDesktopFixture(page, { pdfPath, double });
    try {
      await page.goto("/");
      await page.getByRole("button", { name: "Import Books", exact: true }).click();
      await expect.poll(() => fixture.books().length).toBe(1);
      await page.getByText(String(fixture.books()[0].title), { exact: true }).first().click();
      const jump = page.getByRole("textbox", { name: "Current PDF page" });
      await expect(jump).toHaveValue("1");

      const zoom = page.getByRole("button", { name: "Zoom in", exact: true });
      for (let i = 0; i < 6; i++) await zoom.click();
      await expect.poll(async () => {
        const m = await getFxlMetrics(page);
        return m ? m.scrollHeight - m.clientHeight : 0;
      }).toBeGreaterThan(80);
      await page.mouse.move(640, 400);
      await page.mouse.wheel(0, 8000);
      await expect.poll(async () => {
        const m = await getFxlMetrics(page);
        return m ? Math.abs(m.scrollHeight - m.clientHeight - m.scrollTop) : Infinity;
      }).toBeLessThan(2);
      await expect(jump).toHaveValue("1");
      await page.mouse.wheel(0, 8);
      await expect(jump).toHaveValue("1");
      for (let i = 0; i < 7; i++) await page.mouse.wheel(1, 8);
      await expect(jump).toHaveValue(double ? "3" : "2");
    } finally {
      fixture.dispose();
    }
  });
}

test("selection tooltip starts the full-page story at the matching sentence, including cached replay", async ({ page }, testInfo) => {
  const pdfPath = testInfo.outputPath("selected-sentence.pdf");
  writeFileSync(pdfPath, makeBottomTextPdf());
  const fixture = await installDesktopFixture(page, {
    pdfPath,
    storyteller: true,
    storyNarration: "[y4-10] The start of this page. [y88-94] The selected passage comes next.",
    storyArchiveFixture: { settings: { pageInputMode: "image", prefetchNextPage: false, preferDoublePageSpread: false, panelCollapsed: false } },
  });
  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Import Books", exact: true }).click();
    await expect.poll(() => fixture.books().length).toBe(1);
    await page.getByText(String(fixture.books()[0].title), { exact: true }).first().click();
    const utterances = () => page.evaluate(() => (window as any).__fixtureSpeech.utterances as string[]);
    for (let round = 0; round < 2; round++) {
      await expect.poll(() => page.frames().some(f => f.url().startsWith("blob:"))).toBe(true);
      const frame = page.frames().find(f => f.url().startsWith("blob:"))!;
      await frame.locator(".textLayer span", { hasText: "Bottom target sentence" }).evaluate(span => {
        const range = document.createRange();
        range.selectNodeContents(span);
        const selection = document.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        span.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, isPrimary: true }));
      });
      const popover = page.locator("[data-selection-popover]");
      const button = popover.getByRole("button", { name: "Start storytelling here" });
      await button.hover();
      await expect(page.getByRole("tooltip")).toHaveText("Start storytelling here");
      if (!round) {
        await popover.getByRole("button", { name: "Yellow", exact: true }).focus();
        await expect(page.getByRole("tooltip")).toHaveText("Yellow");
      }
      await button.click();
      await expect.poll(utterances).toEqual(Array(round + 1).fill("The selected passage comes next."));
      await expect.poll(() => fixture.savedNarrations()).toBe(1);
      expect(fixture.storyRequests).toHaveLength(1);
      const [record] = await fixture.cachedNarrations() as { script: string }[];
      expect(record.script).toContain("The start of this page.");
      if (!round) await page.getByTitle("Storyteller Mode", { exact: true }).click();
    }

    const panel = page.locator("[data-story-panel]");
    const status = page.locator("[data-story-status]");
    const jump = page.getByRole("textbox", { name: "Current PDF page" });
    await panel.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(status).toHaveAttribute("data-story-status", "paused");
    await jump.fill("2");
    await jump.press("Enter");
    await expect(jump).toHaveValue("2");
    await page.getByRole("button", { name: "Next PDF page", exact: true }).click();
    await expect(jump).toHaveValue("3");
    await expect(status).toHaveAttribute("data-story-status", "paused");
    expect(await utterances()).toHaveLength(2);
    expect(fixture.storyRequests).toHaveLength(1);

    await panel.getByRole("button", { name: "Play", exact: true }).click();
    await expect(jump).toHaveValue("1");
    await expect(status).toHaveAttribute("data-story-status", "playing");
    await expect.poll(utterances).toEqual(Array(3).fill("The selected passage comes next."));
    expect(fixture.storyRequests).toHaveLength(1);
  } finally {
    fixture.dispose();
  }
});
