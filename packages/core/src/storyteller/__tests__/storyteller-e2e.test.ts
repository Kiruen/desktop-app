import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { useStorytellerStore } from "../../stores/storyteller-store";
import type { AIConfig } from "../../types";
import { extractNarrationTail, generateStorytellerNarrationStream } from "../narrator";
import { DEFAULT_STORYTELLER_SETTINGS, type StorytellerPageSnapshot } from "../types";

interface CapturedRequest {
  url: string;
  method: string;
  body: Record<string, unknown>;
}

function makeAIConfig(baseUrl: string, maxTokens = 512): AIConfig {
  return {
    endpoints: [
      {
        id: "local-e2e",
        name: "Local Test LLM",
        provider: "openai",
        apiKey: "test-key",
        baseUrl,
        useExactRequestUrl: false,
        models: ["storyteller-e2e-model"],
        modelsFetched: true,
      },
    ],
    activeEndpointId: "local-e2e",
    activeModel: "storyteller-e2e-model",
    temperature: 0.7,
    maxTokens,
    slidingWindowSize: 6,
    thinkingEnabled: false,
  };
}

function makePageSnapshot(
  index: number,
  overrides: Partial<StorytellerPageSnapshot> = {},
): StorytellerPageSnapshot {
  return {
    pageKey: `fixed:${index}`,
    pageLabel: `${index + 1} / 10`,
    chapterTitle: "第一章",
    currentText: `第 ${index + 1} 页的正文内容：少年推开古老书房的木门，发现桌上的怀表仍在微微震动。`,
    upcomingText: index < 9 ? `第 ${index + 2} 页预告：怀表背面刻着一行无人见过的暗号。` : "",
    isLastPage: index === 9,
    sectionIndex: index,
    totalSections: 10,
    ...overrides,
  };
}

async function startMockOpenAIServer(
  handler: (
    req: http.IncomingMessage,
    body: Record<string, unknown>,
    res: http.ServerResponse,
  ) => Promise<void> | void,
) {
  const captured: CapturedRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      captured.push({
        url: req.url ?? "",
        method: req.method ?? "GET",
        body: parsed,
      });
      void handler(req, parsed, res);
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    captured,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function writeSSEChunk(res: http.ServerResponse, deltaContent: string) {
  const payload = JSON.stringify({
    id: "chatcmpl-e2e",
    object: "chat.completion.chunk",
    model: "storyteller-e2e-model",
    choices: [{ index: 0, delta: { content: deltaContent }, finish_reason: null }],
  });
  res.write(`data: ${payload}\n\n`);
}

function finishSSE(res: http.ServerResponse) {
  const payload = JSON.stringify({
    id: "chatcmpl-e2e",
    object: "chat.completion.chunk",
    model: "storyteller-e2e-model",
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
  });
  res.write(`data: ${payload}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

describe("storyteller deterministic E2E pipeline", () => {
  const bookId = "e2e-book-1";
  let closeServer: (() => Promise<void>) | null = null;

  afterEach(async () => {
    const store = useStorytellerStore.getState();
    store.clearBookMemory(bookId);
    store.clearAllBookCache(bookId);
    if (closeServer) {
      await closeServer();
      closeServer = null;
    }
  });

  it("chains cross-page memory across 3 pages, hits cache, and regenerates single cleared page", async () => {
    let serverCallCount = 0;
    const server = await startMockOpenAIServer(async (_req, _body, res) => {
      serverCallCount += 1;
      const callIdx = serverCallCount;
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });

      const parts = [
        `第${callIdx}轮说书开场，少年握紧了怀表。`,
        "空气里仿佛还留着上一刻的微光。",
        "不过别急，表盖下还藏着意想不到的秘密呢！\n",
        `---SUMMARY---\n累计到第${callIdx}轮的剧情记忆摘要。\n`,
        `---HOOK---\n第${callIdx}轮伏笔`,
      ];

      for (const part of parts) {
        writeSSEChunk(res, part);
        await new Promise((r) => setTimeout(r, 15));
      }
      finishSSE(res);
    });
    closeServer = server.close;

    const store = useStorytellerStore.getState();
    store.clearBookMemory(bookId);
    store.clearAllBookCache(bookId);
    const aiConfig = makeAIConfig(server.baseUrl);
    const settings = {
      ...DEFAULT_STORYTELLER_SETTINGS,
      persona: "storyteller" as const,
      foreshadowing: "every-page" as const,
    };

    const runPageWithCache = async (index: number) => {
      const snapshot = makePageSnapshot(index);
      const cached = useStorytellerStore.getState().getCachedPage(bookId, snapshot.pageKey);
      if (cached) {
        useStorytellerStore.getState().saveBookMemory(bookId, {
          runningSummary: cached.updatedSummary,
          recentNarrationTail: extractNarrationTail(cached.script),
          lastPageKey: snapshot.pageKey,
          incrementPages: false,
        });
        return { fromCache: true, script: cached.script, firstSentenceCount: 0 };
      }

      const firstSentences: string[] = [];
      const memory = useStorytellerStore.getState().getBookMemory(bookId);
      const result = await generateStorytellerNarrationStream({
        aiConfig,
        bookTitle: "时间旅人",
        snapshot,
        memory,
        settings,
        onFirstSentence: (sentence) => firstSentences.push(sentence),
      });

      useStorytellerStore.getState().saveCachedPage(bookId, {
        pageKey: snapshot.pageKey,
        pageLabel: snapshot.pageLabel,
        script: result.script,
        speechSegments: result.speechSegments,
        updatedSummary: result.updatedSummary,
        cliffhangerNote: result.cliffhangerNote,
        sourceExcerpt: result.sourceExcerpt,
        promptPreview: result.promptPreview,
        cachedAt: Date.now(),
      });
      useStorytellerStore.getState().saveBookMemory(bookId, {
        runningSummary: result.updatedSummary,
        recentNarrationTail: extractNarrationTail(result.script),
        lastPageKey: snapshot.pageKey,
      });

      return {
        fromCache: false,
        script: result.script,
        firstSentenceCount: firstSentences.length,
      };
    };

    // Pages 1, 2, 3 generated sequentially
    const p1 = await runPageWithCache(0);
    const p2 = await runPageWithCache(1);
    const p3 = await runPageWithCache(2);

    expect(p1.fromCache).toBe(false);
    expect(p1.firstSentenceCount).toBe(1);
    expect(p2.fromCache).toBe(false);
    expect(p3.fromCache).toBe(false);
    expect(serverCallCount).toBe(3);

    // Verify Page 2 prompt received Page 1's memory summary & tail
    const req2Messages = JSON.stringify(server.captured[1]?.body.messages ?? []);
    expect(req2Messages).toContain("累计到第1轮的剧情记忆摘要");
    expect(req2Messages).toContain("表盖下还藏着意想不到的秘密呢");

    // Verify Page 3 prompt received Page 2's updated memory summary
    const req3Messages = JSON.stringify(server.captured[2]?.body.messages ?? []);
    expect(req3Messages).toContain("累计到第2轮的剧情记忆摘要");

    // Re-reading Page 2 hits persistent cache without calling LLM
    const p2Cached = await runPageWithCache(1);
    expect(p2Cached.fromCache).toBe(true);
    expect(serverCallCount).toBe(3);

    // Clear ONLY Page 2 cache; Page 1 & 3 remain cached, Page 2 regenerates cleanly
    useStorytellerStore.getState().clearCachedPage(bookId, "fixed:1");
    expect(useStorytellerStore.getState().getCachedPage(bookId, "fixed:0")).not.toBeNull();
    expect(useStorytellerStore.getState().getCachedPage(bookId, "fixed:1")).toBeNull();
    expect(useStorytellerStore.getState().getCachedPage(bookId, "fixed:2")).not.toBeNull();

    const p2Regen = await runPageWithCache(1);
    expect(p2Regen.fromCache).toBe(false);
    expect(p2Regen.script).toContain("第4轮说书开场");
    expect(serverCallCount).toBe(4);
  });

  it("sends multimodal image_url payload for scanned/image-only PDF pages", async () => {
    const server = await startMockOpenAIServer((_req, _body, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
      writeSSEChunk(
        res,
        "画面上画着一座被雪覆盖的小木屋，窗子里透出暖黄的灯光。\n---SUMMARY---\n雪夜小屋亮起灯光。",
      );
      finishSSE(res);
    });
    closeServer = server.close;

    const fakeImage = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/";
    const result = await generateStorytellerNarrationStream({
      aiConfig: makeAIConfig(server.baseUrl),
      bookTitle: "雪夜绘本",
      snapshot: makePageSnapshot(0, {
        currentText: "",
        pageImages: [fakeImage],
      }),
      settings: {
        ...DEFAULT_STORYTELLER_SETTINGS,
        pageInputMode: "image",
      },
    });

    expect(result.script).toContain("小木屋");
    expect(result.promptPreview?.imageCount).toBe(1);
    expect(result.promptPreview?.imageBytesApprox).toBeGreaterThan(20);

    const userMsg = (server.captured[0]?.body.messages as Array<{ content: unknown }>)?.[1];
    expect(Array.isArray(userMsg?.content)).toBe(true);
    const parts = userMsg.content as Array<{ type: string; image_url?: { url: string } }>;
    expect(parts.some((p) => p.type === "image_url" && p.image_url?.url === fakeImage)).toBe(true);
  });

  it("fails cleanly when LLM endpoint is offline or stalls past timeoutMs", async () => {
    // 1) Offline port (bind then close immediately so connection refuses)
    const temp = http.createServer();
    await new Promise<void>((resolve) => temp.listen(0, "127.0.0.1", () => resolve()));
    const offlinePort = (temp.address() as AddressInfo).port;
    await new Promise<void>((resolve) => temp.close(() => resolve()));

    await expect(
      generateStorytellerNarrationStream({
        aiConfig: makeAIConfig(`http://127.0.0.1:${offlinePort}`),
        bookTitle: "离线测试",
        snapshot: makePageSnapshot(0),
        settings: DEFAULT_STORYTELLER_SETTINGS,
        timeoutMs: 2000,
      }),
    ).rejects.toThrow();

    // 2) Stalled server that never ends the SSE stream
    const openResponses: http.ServerResponse[] = [];
    const stalledServer = await startMockOpenAIServer((_req, _body, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
      openResponses.push(res);
      // Intentionally hang without sending complete narration or closing
    });
    closeServer = async () => {
      for (const r of openResponses) {
        r.destroy();
      }
      await stalledServer.close();
    };

    const startedAt = performance.now();
    await expect(
      generateStorytellerNarrationStream({
        aiConfig: makeAIConfig(stalledServer.baseUrl),
        bookTitle: "卡死超时测试",
        snapshot: makePageSnapshot(0),
        settings: DEFAULT_STORYTELLER_SETTINGS,
        timeoutMs: 300,
      }),
    ).rejects.toThrow();
    expect(performance.now() - startedAt).toBeLessThan(2500);
  });
});
