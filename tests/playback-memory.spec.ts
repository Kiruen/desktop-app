import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { installDesktopFixture } from "./desktop-fixture";

test("replays and turns cached screenshot pages without rendering or submitting them again", async ({ page, browser }, info) => {
  const rounds = Number(process.env.READER_MEMORY_ROUNDS || 36);
  test.setTimeout(Math.max(120_000, rounds * 3500));
  const pdfPath = process.env.READER_MEMORY_PDF;
  const targetPage = Number(process.env.READER_MEMORY_PAGE || 1);
  const desktop = await installDesktopFixture(page, { pdfPath, storyteller: true, inputMode: "image", prefetch: true });
  const cdp = await page.context().newCDPSession(page);
  const processes = await browser.newBrowserCDPSession();
  const samples: object[] = [];
  await page.addInitScript(() => {
    const encode = HTMLCanvasElement.prototype.toDataURL;
    (window as any).__jpegEncodes = 0;
    HTMLCanvasElement.prototype.toDataURL = function(...args) {
      if (args[0] === "image/jpeg") (window as any).__jpegEncodes++;
      return encode.apply(this, args);
    };
  });
  async function sample(stage: string) {
    const heap = await cdp.send("Runtime.getHeapUsage");
    const dom = await cdp.send("Memory.getDOMCounters");
    const { processInfo } = await processes.send("SystemInfo.getProcessInfo");
    const pids = processInfo.filter(p => p.type.toLowerCase() === "renderer").map(p => p.id);
    let privateMiB: number | undefined;
    if (process.platform === "win32" && pids.length) {
      privateMiB = Number(execFileSync("powershell.exe", ["-NoProfile", "-Command",
        "(Get-Process -Id " + pids.join(",") + " -ErrorAction SilentlyContinue | Measure-Object PrivateMemorySize64 -Sum).Sum"],
        {encoding:"utf8", windowsHide:true}).trim()) / 1048576;
      expect(privateMiB).toBeLessThan(2048);
    }
    const metrics = {stage, privateMiB, usedHeapMiB:heap.usedSize/1048576, ...dom,
      encodes: await page.evaluate(() => (window as any).__jpegEncodes), requests: desktop.storyRequests.length};
    samples.push(metrics);
    await writeFile(info.outputPath("playback-memory.json"), JSON.stringify(samples,null,2));
    return metrics;
  }
  try {
    await page.goto("/");
    await page.getByRole("button", {name:"Import Books", exact:true}).click();
    await expect.poll(() => desktop.books().length).toBe(1);
    const pdfTitle = String(desktop.books()[0].title);
    await page.getByText(pdfTitle, {exact:true}).filter({visible:true}).first().click();
    if (targetPage > 1) {
      const jump = page.getByRole("textbox", {name:"Current PDF page"});
      await jump.fill(String(targetPage)); await jump.press("Enter");
      await expect(jump).toHaveValue(String(targetPage));
    }
    await page.getByTitle("Storyteller Mode", {exact:true}).filter({visible:true}).click();
    const button = (name:string) => page.getByRole("button", {name,exact:true}).filter({visible:true}).last();
    if (pdfPath) {
      const ready = async () => new Set((await desktop.cachedNarrations()).map((r:any) => r.pageKey));
      await expect.poll(async () => (await ready()).has("fixed:" + (targetPage + 2)),{timeout:60000}).toBe(true);
      await button("Next Page").click();
      await expect.poll(async () => (await ready()).has("fixed:" + (targetPage + 3)),{timeout:60000}).toBe(true);
      await button("Previous Page").click();
      await expect(page.getByRole("textbox", {name:"Current PDF page"})).toHaveValue(String(targetPage));
    } else {
      await expect.poll(() => desktop.savedNarrations()).toBe(3);
    }
    const baseline = await sample("generated and prefetched three distinct pages");
    expect(baseline.encodes).toBeGreaterThan(0);
    const spoken = () => page.evaluate(() => (window as any).__fixtureSpeech.utterances.length as number);
    for (let i=0; i<rounds; i++) {
      const before = await spoken();
      await button(["Replay Page","Next Page","Replay Page","Previous Page"][i%4]).click();
      await expect.poll(spoken).toBeGreaterThan(before);
      if ((i+1)%12 === 0) {
        const current = await sample("cached playback " + (i+1));
        expect(current.encodes).toBe(baseline.encodes);
        expect(current.requests).toBe(baseline.requests);
      }
    }
    const steady = samples.slice(2) as {privateMiB?:number}[];
    const sizes = steady.map(s=>s.privateMiB).filter((n): n is number=>n !== undefined);
    if (sizes.length >= 2) expect(sizes.at(-1)! - sizes[0]).toBeLessThan(128);
    await button("Clear Page Cache & Regenerate").click();
    await expect.poll(() => desktop.storyRequests.length).toBeGreaterThan(baseline.requests);
    expect(await page.evaluate(() => (window as any).__jpegEncodes)).toBeGreaterThan(baseline.encodes);
    await page.getByTitle("Storyteller Mode", {exact:true}).filter({visible:true}).click();
    await page.locator("[data-tab-bar]").getByText(pdfTitle,{exact:true}).locator("..").locator("button").dispatchEvent("click");
    await sample("closed book");
  } finally {
    await writeFile(info.outputPath("playback-memory.json"), JSON.stringify(samples,null,2));
    await cdp.detach();
    await processes.detach();
    desktop.dispose();
  }
});
