import { testAIEndpoint } from "../../ai/test-endpoint";
import { describe, expect, it } from "vitest";
import { useStorytellerStore } from "../../stores/storyteller-store";
import type { AIConfig } from "../../types";
import {
  narrationCues,
  extractNarrationTail,
  generateStorytellerNarrationStream,
  parseStorytellerResponse,
  sanitizeSpokenScript,
  splitStorytellerSpeech,
} from "../narrator";
import { buildStorytellerPrompts } from "../prompt";
import { DEFAULT_STORYTELLER_SETTINGS, narrationCacheKey } from "../types";

describe("storyteller prompt, cache & narrator", () => {
  it("shares scripts across display settings and keys only effective narration options", () => {
    const base = DEFAULT_STORYTELLER_SETTINGS;
    const scope = (settings: Partial<typeof base>) => narrationCacheKey("book", { ...base, ...settings });
    expect(scope({panelOpacity: 0.4, panelCollapsed: true, panelPosition: {x: 0, y: 0},
      showSubtitles: false, highlightSource: false, pageTurnDelayMs: 25, prefetchCount: 4,
      customPersonaPrompt: "unused", imageQuality: "high"})).toBe(scope({}));
    expect(scope({perspective: "third"})).not.toBe(scope({}));
    expect(scope({foreshadowing: "off", spoilerHorizonPages: 1})).toBe(scope({foreshadowing: "off", spoilerHorizonPages: 5}));
    expect(scope({pageInputMode: "image", imageQuality: "high"})).not.toBe(scope({pageInputMode: "image"}));
  });
  it("maps narration to the cited passage or screenshot region and clears transitions", () => {
    const script = "[2]改写。 [0]伏笔。 [1]回顾。 [y21-38]插画。 [y99-20]无效。";
    expect(narrationCues(script, ["改写。", "伏笔。", "回顾。", "插画。", "无效。"], ["甲", "乙"]))
      .toEqual([{ text: "乙" }, null, { text: "甲" }, { top: 21, bottom: 38 }, null]);
  });
  it("builds compact prompts with cross-page memory and foreshadowing", () => {
    const { systemPrompt, userPrompt } = buildStorytellerPrompts({
      bookTitle: "小王子",
      chapterTitle: "第一章",
      pageLabel: "第 3 页",
      currentText: "狐狸走过来说：如果你驯服了我，我们就会彼此需要。",
      upcomingText: "第二天小王子又回到麦田边，狐狸告诉了他一个关于玫瑰的秘密。",
      runningSummary: "小王子离开了自己的星球，来到地球寻找朋友。",
      recentNarrationTail: "于是，小王子坐了下来，静静看着眼前的麦田。",
      isFirstPage: false,
      isLastPage: false,
      settings: {
        ...DEFAULT_STORYTELLER_SETTINGS,
        persona: "bedtime",
        foreshadowing: "every-page",
        spoilerHorizonPages: 3,
      },
    });

    expect(systemPrompt.length).toBeLessThan(260);
    expect(systemPrompt).toContain("睡前伴读者");
    expect(systemPrompt).toContain("---SUMMARY---");
    expect(userPrompt).toContain("小王子离开了自己的星球");
    expect(userPrompt).toContain("于是，小王子坐了下来");
    expect(userPrompt).toContain("狐狸走过来说");
    expect(userPrompt).toContain("玫瑰的秘密");
  });

  it("omits upcoming text when foreshadowing is off and supports image mode prompt", () => {
    const { systemPrompt, userPrompt } = buildStorytellerPrompts({
      bookTitle: "绘本故事",
      pageLabel: "第 1 页",
      currentText: "",
      hasPageImages: true,
      upcomingText: "后文大剧透",
      settings: {
        ...DEFAULT_STORYTELLER_SETTINGS,
        foreshadowing: "off",
      },
    });

    expect(systemPrompt).toContain("不提后续内容");
    expect(userPrompt).toContain("图片画面");
    expect(userPrompt).not.toContain("后文大剧透");
  });

  it("parses fast delimiter format and strips think tags", () => {
    const raw = [
      "<think>思考……</think>",
      "就在这时候，小狐狸慢慢走近了麦田。你想知道它接下来要说什么吗？",
      "---SUMMARY---",
      "小王子遇见了狐狸，理解了驯服的意义。",
      "---HOOK---",
      "狐狸即将揭开玫瑰的秘密",
    ].join("\n");

    const parsed = parseStorytellerResponse(raw, "旧摘要");
    expect(parsed.script).toBe("就在这时候，小狐狸慢慢走近了麦田。你想知道它接下来要说什么吗？");
    expect(parsed.updatedSummary).toBe("小王子遇见了狐狸，理解了驯服的意义。");
    expect(parsed.cliffhangerNote).toBe("狐狸即将揭开玫瑰的秘密");
  });

  it("parses legacy JSON wrapped in markdown fences", () => {
    const raw = [
      "```json",
      JSON.stringify({
        script: "夜深了，**小灯**（轻笑）还亮着。",
        updated_summary: "夜深人静。",
        cliffhanger_note: "",
      }),
      "```",
    ].join("\n");

    const parsed = parseStorytellerResponse(raw, "旧摘要");
    expect(parsed.script).toBe("夜深了，小灯还亮着。");
    expect(parsed.updatedSummary).toBe("夜深人静。");
    expect(parsed.cliffhangerNote).toBeUndefined();
  });

  it("sanitizes stage directions and splits speech into balanced chunks", () => {
    const cleaned = sanitizeSpokenScript("## 标题\n- 第一句。（轻笑）[停顿] 第二句！");
    expect(cleaned).toBe("标题\n第一句。 第二句！");

    const segments = splitStorytellerSpeech("嗯。这页故事刚刚开始。接下来还有更神奇的事情发生呢！");
    expect(segments.length).toBe(2);
    expect(segments[0]).toBe("嗯。这页故事刚刚开始。");

    const tail = extractNarrationTail("第一句。第二句比较完整。最后一句收尾也很自然。");
    expect(tail).toContain("最后一句收尾也很自然。");
  });

  it("persists and clears per-page cache in storyteller store", () => {
    const store = useStorytellerStore.getState();
    store.clearAllBookCache("book-test");

    store.saveCachedPage("book-test", {
      pageKey: "fixed:4",
      pageLabel: "5 / 367",
      script: "缓存讲述内容。",
      speechSegments: ["缓存讲述内容。"],
      updatedSummary: "第5页摘要。",
      sourceExcerpt: "原文",
      cachedAt: Date.now(),
    });

    const hit = store.getCachedPage("book-test", "fixed:4");
    expect(hit?.script).toBe("缓存讲述内容。");

    store.clearCachedPage("book-test", "fixed:4");
    expect(store.getCachedPage("book-test", "fixed:4")).toBeNull();
  });

  it.skipIf(!process.env.OLLAMA_TEST_URL)("streams narration from the configured Ollama model", async () => {
    const baseUrl = process.env.OLLAMA_TEST_URL!;
    const model = process.env.OLLAMA_TEST_MODEL || "qwen3.5:9b";
    const response = await fetch(baseUrl + "/api/tags");
    expect((await response.json()).models.map((entry: { name: string }) => entry.name)).toContain(model);
    const aiConfig: AIConfig = {
      endpoints: [
        {
          id: "ollama-local",
          name: "Ollama",
          provider: "ollama",
          apiKey: "",
          baseUrl,
          useExactRequestUrl: false,
          models: [model],
          modelsFetched: true,
        },
      ],
      activeEndpointId: "ollama-local",
      activeModel: model,
      temperature: 0.7,
      maxTokens: 512,
      slidingWindowSize: 6,
      thinkingEnabled: false,
    };

    expect((await testAIEndpoint(aiConfig.endpoints[0], { model })).testedModel).toBe(model);
    let firstSentenceAt = 0;
    const result = await generateStorytellerNarrationStream({
      aiConfig,
      bookTitle: "我看见的世界",
      snapshot: {
        pageKey: "fixed:4",
        pageLabel: "5 / 367",
        chapterTitle: "第一章",
        currentText:
          "我开始意识到，即使身为一个生活在社会边缘的少女，我心目中的理想国度依然是科学世界。算法、大规模数据和原始算力正在改写历史。",
        upcomingText: "几个月前，我曾在《纽约时报》发表专栏文章，尝试总结这些紧张关系。",
        isLastPage: false,
        sectionIndex: 4,
        totalSections: 367,
      },
      settings: {
        ...DEFAULT_STORYTELLER_SETTINGS,
        persona: "bedtime",
        condensation: "balanced",
        foreshadowing: "occasional",
      },
      onFirstSentence: (sentence) => {
        if (!firstSentenceAt && sentence.length > 0) {
          firstSentenceAt = performance.now();
        }
      },
    });

    console.log("[E2E Ollama Storyteller]", {
      model,
      firstSentenceMs: result.promptPreview?.firstSentenceMs,
      totalMs: result.promptPreview?.durationMs,
      inputChars: result.promptPreview?.estimatedInputChars,
      script: result.script,
      summary: result.updatedSummary,
      hook: result.cliffhangerNote,
    });

    const objective = await generateStorytellerNarrationStream({
      aiConfig, bookTitle: "回忆录",
      snapshot: { pageKey: "fixed:1", pageLabel: "2 / 2", chapterTitle: "",
        currentText: "我叫林秋。我当时怀疑门是周明打开的，但我没看见是谁开的。",
        upcomingText: "", isLastPage: true, sectionIndex: 1, totalSections: 2 },
      settings: { ...DEFAULT_STORYTELLER_SETTINGS, perspective: "third", persona: "mentor",
        narrationLanguage: "zh", condensation: "concise", foreshadowing: "off" },
    });
    expect(objective.script).toContain("林秋");
    expect(objective.script).toContain("周明");
    expect(objective.script).toMatch(/怀疑|猜|可能|也许|以为|推测/);
    expect(objective.script).not.toMatch(/我当时|我怀疑|我叫林秋/);
    console.log("Third-person retelling:", objective.script);
    expect(result.script.length).toBeGreaterThan(10);
    expect(result.speechSegments.length).toBeGreaterThanOrEqual(1);
    expect(result.promptPreview?.firstSentenceMs ?? 0).toBeGreaterThan(0);
  }, 180000);
});
