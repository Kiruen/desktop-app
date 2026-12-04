import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { installDesktopFixture } from "./desktop-fixture";

test("real screenshot narration plays the last sentence and advances to the next page with GPU speech", async ({ page }, info) => {
  const pdfPath = process.env.READER_PLAYBACK_SAMPLE;
  test.skip(!pdfPath || !process.env.OLLAMA_TEST_URL || !process.env.READER_TEST_GPU, "Requires a two-page PDF, Ollama and GPU TTS");
  test.setTimeout(240000);
  const fixture = await installDesktopFixture(page, { storyteller: true, live: true, inputMode: "image",
    prefetch: false, gpuSpeech: { rate: 1.5 }, pdfPath });
  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Import Books" }).click();
    await page.getByText("Live playback sample", {exact:true}).filter({visible:true}).first().click();
    await page.getByTitle("Storyteller Mode", {exact:true}).filter({visible:true}).waitFor();
    await page.evaluate(() => {
      const w = window as any;
      const byBytes = new Map<string,string>();
      const byBuffer = new WeakMap<AudioBuffer,string>();
      const key = async (bytes: ArrayBuffer) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))).join(",");
      const synth = w.__fixtureGpu;
      w.__fixtureGpu = async (data: number[]) => {
        const text = JSON.parse(new TextDecoder().decode(new Uint8Array(data))).input;
        const value = await synth(data);
        const bytes = Uint8Array.from(atob(value), c => c.charCodeAt(0));
        byBytes.set(await key(bytes.buffer),text);
        return value;
      };
      const decode = AudioContext.prototype.decodeAudioData;
      AudioContext.prototype.decodeAudioData = async function(bytes: ArrayBuffer) {
        const id = await key(bytes);
        const buffer = await decode.call(this,bytes);
        byBuffer.set(buffer,byBytes.get(id) || "");
        return buffer;
      };
      const play = AudioBufferSourceNode.prototype.start;
      w.__realSpeechEvents = [];
      w.__sampleStarted = performance.now();
      AudioBufferSourceNode.prototype.start = function(...args) {
        play.apply(this,args);
        if (!this.buffer) return;
        const buffer = this.buffer;
        const ms = performance.now() - w.__sampleStarted;
        const secondsUntilStart = Math.max(0, (args[0] ?? 0) - this.context.currentTime);
        const event = { text:byBuffer.get(buffer) || "", ms, scheduledStartMs:ms + secondsUntilStart * 1000,
          seconds:buffer.duration, hz:buffer.sampleRate, ended:false, endedMs:0,
          audible:buffer.getChannelData(0).some(x => Math.abs(x)>.005) };
        w.__realSpeechEvents.push(event);
        this.addEventListener("ended", () => {
          event.ended = true;
          event.endedMs = performance.now() - w.__sampleStarted;
        }, {once:true});
      };
    });
    await page.getByTitle("Storyteller Mode", {exact:true}).filter({visible:true}).click();
    const results = async () => (await fixture.cachedNarrations()) as {pageKey:string;speechSegments:string[];promptPreview:{durationMs:number;imageCount:number;firstSentenceMs:number}}[];
    await expect.poll(async () => (await results()).some(entry => entry.pageKey === "fixed:1"), {timeout:180000,intervals:[1000]}).toBe(true);
    const first = (await results()).find(entry => entry.pageKey === "fixed:0")!;
    const next = (await results()).find(entry => entry.pageKey === "fixed:1")!;
    expect(first.promptPreview.imageCount).toBeGreaterThan(0);
    expect(next.promptPreview.imageCount).toBeGreaterThan(0);
    const tidy = (s:string) => s.replace(/[\p{P}\p{Z}\s]/gu,"");
    const events = () => page.evaluate(() => (window as any).__realSpeechEvents as {text:string;ms:number;scheduledStartMs:number;seconds:number;hz:number;ended:boolean;endedMs:number;audible:boolean}[]);
    const lastSentence = tidy(first.speechSegments.at(-1)!);
    const firstNext = tidy(next.speechSegments[0]);
    const findLast = (played: Awaited<ReturnType<typeof events>>) => played.findIndex(e => e.ended && e.audible && tidy(e.text).includes(lastSentence));
    await expect.poll(async () => {
      const played=await events();
      const index=findLast(played);
      return index>=0 && played.slice(index+1).some(e=>e.ended && e.audible && e.scheduledStartMs >= played[index].endedMs - 150 && tidy(e.text).includes(firstNext));
    }, {timeout:45000}).toBe(true);
    const played=await events();
    const report={ model:process.env.OLLAMA_TEST_MODEL, pages:[first,next].map((entry,i)=>({
      physical:Number(process.env.READER_FIRST_PHYSICAL_PAGE || 1)+i, segments:entry.speechSegments.length,
      durationMs:entry.promptPreview.durationMs,firstSentenceMs:entry.promptPreview.firstSentenceMs,images:entry.promptPreview.imageCount,
    })),audio:played.map(({text,...metrics})=>({...metrics,characters:text.length,sha256:createHash("sha256").update(text).digest("hex")})),lastSentenceIndex:findLast(played)};
    await writeFile(info.outputPath("playback.json"),JSON.stringify(report,null,2));
  } finally { fixture.dispose(); }
});
