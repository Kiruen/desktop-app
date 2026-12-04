import { appendFileSync, readFileSync, existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import type { AIConfig } from "../../types";
import { DEFAULT_STORYTELLER_SETTINGS } from "../types";
import type { StorytellerBookMemory } from "../types";
import { extractNarrationTail, generateStorytellerNarrationStream, groundedEdits, narrationSourceBlocks, pageReviewReasons, sanitizeSpokenScript } from "../narrator";

interface Sample { book: string; group: string; page: number; total: number; text: string; image: string; ocr?: string }
it("retains names, relations and dates across physical text wraps while preserving code", () => {
  expect(narrationSourceBlocks("她出生在北\r\n京，在成\r\n都长大。\r\nprintf(x);\r\n下一段。")).toEqual(["她出生在北京，在成都长大。", "printf(x);", "下一段。"]);
  expect(narrationSourceBlocks("The city was New\nYork. She moved away.")).toEqual(["The city was New York.", "She moved away."]);
});

it("removes repeated reporting frames for technical actions and preserves attributed opinions", () => {
  const draft = "[1]作者指出，编译会生成字节码。随后，作者补充，指令会被解码。作者认为，当时的选择并不理想。";
  expect(sanitizeSpokenScript(draft)).toBe("编译会生成字节码。指令会被解码。作者认为，当时的选择并不理想。");
});

it("repairs only verifiable facts after the spoken lead and preserves referenced sentences", () => {
  const source = ["门外的松树矗立了许多年。","老师借给她一台计算器。","几位同学在图书馆学习。"];
  const segments = ["门外有松树。","她买了一台新的计算器。","话题又回到校园。"];
  const result = groundedEdits("1|1|松树矗立了许多年。\n2|2|老师借给她一台计算器。\n3|3|几位同学在图书馆。\n4|3|她和同学们在图书馆一起学习。\n6|0|胡编。",source, segments,new Set([0,2]));
  expect(result.map(edit => edit.sentence)).toEqual([1,3]);
  expect(groundedEdits("2|1|老师去海边看鲸鱼。",source,segments,new Set([0]))).toEqual([]);
  expect(pageReviewReasons([source[0].repeat(30), source[2]], "门外有松树。", "")).not.toEqual([]);
});

async function whenHostIsIdle<T>(generate: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const idle = process.env.STORY_LISTENING_IDLE_SIGNAL;
  const interactive = process.env.STORY_LISTENING_INTERACTIVE_SIGNAL;
  for (;;) {
    while (idle && (!existsSync(idle) || Math.abs(Date.now() - Number(readFileSync(idle,"utf8"))) > 10000)) {
      await delay(500);
    }
    const controller = new AbortController();
    const poll = interactive ? setInterval(() => {
      if (existsSync(interactive) && readFileSync(interactive,"utf8").trim() === "1") controller.abort("Reader requested the shared model");
    }, 400) : undefined;
    try {
      return await generate(controller.signal);
    } catch (err) {
      if (!controller.signal.aborted) throw err;
    } finally {
      clearInterval(poll);
    }
  }
}

const endpoint = process.env.OLLAMA_TEST_URL;
const corpus = process.env.STORY_LISTENING_CORPUS;
const output = process.env.STORY_LISTENING_OUTPUT;
it.skipIf(!endpoint || !corpus || !output)("records consecutive real pages for per-script listening assessment", async () => {
  const model = process.env.OLLAMA_TEST_MODEL || "qwen3.5:9b";
  const aiConfig: AIConfig = { endpoints: [{ id: "local", name: "Ollama", provider: "ollama", apiKey: "", baseUrl: endpoint!, models: [model], modelsFetched: true, useExactRequestUrl: false }], activeEndpointId: "local", activeModel: model, temperature: 0.15, maxTokens: 800, slidingWindowSize: 6, thinkingEnabled: false };
  const pages: Sample[] = JSON.parse(readFileSync(corpus!, "utf8"));
  const rounds = Number(process.env.STORY_LISTENING_ROUNDS ?? 2);
  const failures: string[] = [];
  const completed: Array<{ book: string; group: string; page: number; round: number; model: string; script: string; summary: string }> =
    existsSync(output!) ? readFileSync(output!, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
  for (let round = 0; round < rounds; round++) {
    let last: Sample | undefined;
    let memory: StorytellerBookMemory | null = null;
    for (const p of pages) {
      if (last?.group !== p.group || last.page + 1 !== p.page) memory = null;
      const previous = memory?.recentNarrationTail ?? "";
      const prior = completed.find(row => row.round === round && row.book === p.book && row.group === p.group && row.page === p.page);
      if (prior) {
        if (prior.model !== model || typeof prior.summary !== "string") throw new Error("Existing results are incompatible");
        memory = {bookId:p.book, runningSummary:prior.summary, recentNarrationTail:extractNarrationTail(prior.script), lastPageKey:"fixed:" + (p.page - 1), pagesReadCount:(memory?.pagesReadCount ?? 0) + 1, updatedAt:Date.now()};
        last = p;
        continue;
      }
      const title = p.book === "memoir" ? "我看见的世界 · 李飞飞自传" : "深入浅出 Java 虚拟机设计与实现";
      const generate = (signal: AbortSignal) => generateStorytellerNarrationStream({ aiConfig, signal, bookTitle: title, memory, priority:"background", timeoutMs: 120000,
        snapshot: { pageKey: "fixed:" + (p.page - 1), pageLabel: p.page + " / " + p.total, chapterTitle: "", upcomingText: "", currentText: p.text, previousSourceTail: last?.group === p.group ? (last.text || last.ocr || '').slice(-380) : undefined, scanText: p.ocr ? [p.ocr] : undefined, pageImages: p.text && round % 2 === 0 ? undefined : [p.image], isLastPage: false, sectionIndex: p.page - 1, totalSections: p.total },
        settings: { ...DEFAULT_STORYTELLER_SETTINGS, perspective: "third", persona: "mentor", condensation: round % 2 === 0 ? "balanced" : "narrative", narrationLanguage: "zh" } });
      const result = await whenHostIsIdle(generate);
      appendFileSync(output!, JSON.stringify({book:p.book, group:p.group, page:p.page, round, model, previous, summary:result.updatedSummary, script:result.script, durationMs:result.promptPreview?.durationMs, imageCount:result.promptPreview?.imageCount, firstMs:result.promptPreview?.firstSentenceMs}) + "\n");
      const labels = result.script.match(/(?:作者|笔者)(?:分析|指出|补充|提到|强调|说明|总结|介绍|表示|认为)[，,：:]/gu) ?? [];
      if (labels.length > 1) failures.push(p.book + p.page + " repeated reporting frames: " + labels.join("/"));
      if (!result.script.trim()) failures.push(p.book + p.page + " empty");
      memory = { bookId:p.book, runningSummary:result.updatedSummary, recentNarrationTail:extractNarrationTail(result.script), lastPageKey:result.pageKey, pagesReadCount:(memory?.pagesReadCount ?? 0)+1, updatedAt:Date.now() };
      last = p;
    }
  }
  expect(failures).toEqual([]);
}, 3600000);
