import { eligibleEvidence, listeningDue, normalizeListening, relatedEvidence } from "../listening";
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
  stripNarrationMargins,
  splitStorytellerSpeech,
} from "../narrator";
import { buildStorytellerPrompts } from "../prompt";
import { DEFAULT_STORYTELLER_SETTINGS, narrationCacheKey } from "../types";

describe("storyteller prompt, cache & narrator", () => {
  it("adds enabled reader instructions to the exact system request and versions their cached scripts",()=>{
    const input={bookTitle:"Example",pageLabel:"1",currentText:"Example page"};
    const preset={id:"style",name:"Short",text:"用简短问题收尾",enabled:true};
    const settings={...DEFAULT_STORYTELLER_SETTINGS,promptPresets:[preset]};
    expect(buildStorytellerPrompts({...input,settings}).systemPrompt).toContain(preset.text);
    expect(narrationCacheKey("book",settings)).not.toBe(narrationCacheKey("book",DEFAULT_STORYTELLER_SETTINGS));
    expect(narrationCacheKey("book",{...settings,promptPresets:[{...preset,enabled:false}]})).toBe(narrationCacheKey("book",DEFAULT_STORYTELLER_SETTINGS));
  });
  it("shares scripts across display settings and keys only effective narration options", () => {
    const base = DEFAULT_STORYTELLER_SETTINGS;
    const scope = (settings: Partial<typeof base>) => narrationCacheKey("book", { ...base, ...settings });
    expect(scope({panelOpacity: 0.4, panelCollapsed: true, panelPosition: {x: 0, y: 0},
      showSubtitles: false, highlightSource: false, pageTurnDelayMs: 25, prefetchCount: 4,
      customPersonaPrompt: "unused"})).toBe(scope({}));
    expect(scope({imageQuality: "high"})).not.toBe(scope({}));
    expect(scope({perspective: "third"})).not.toBe(scope({}));
    expect(scope({crossPageOverlap: true})).not.toBe(scope({}));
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
      currentText: "狐狸走过来说：“如果你驯服了我，我们就会彼此需要。”《小王子》记下了这句话。",
      adjacentPageText: "玫瑰在小王子的星球上等着他回来。",
      adjacentPageLabel: "第 4 页",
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

    expect(systemPrompt.length).toBeLessThan(320);
    expect(systemPrompt).toContain("正文每一级标题逐字读出，按原顺序");
    expect(systemPrompt).toContain("页眉页脚的书名、章名和页码跳过");
    expect(systemPrompt).toContain("禁止逐字照抄");
    expect(systemPrompt).toContain("引号内文字和书名号中的作品名必须完整读出");
    expect(systemPrompt).toContain("睡前伴读者");
    expect(systemPrompt).toContain("---SUMMARY---");
    expect(userPrompt).toContain("小王子离开了自己的星球");
    expect(userPrompt).toContain("于是，小王子坐了下来");
    expect(userPrompt).toContain("狐狸走过来说：“如果你驯服了我，我们就会彼此需要。”");
    expect(userPrompt).toContain("《小王子》记下了这句话");
    expect(userPrompt).toContain("玫瑰的秘密");
    expect(userPrompt).toContain("紧邻下一页（第 4 页）上下文");
    expect(userPrompt).toContain("玫瑰在小王子的星球上等着他回来");
  });

  it("omits upcoming text when foreshadowing is off and supports image mode prompt", () => {
    const { systemPrompt, userPrompt } = buildStorytellerPrompts({
      bookTitle: "绘本故事",
      pageLabel: "第 1 页",
      currentText: "",
      hasPageImages: true,
      adjacentPageText: "下一页的故事继续发展。",
      adjacentPageLabel: "第 2 页",
      upcomingText: "后文大剧透",
      settings: {
        ...DEFAULT_STORYTELLER_SETTINGS,
        foreshadowing: "off",
      },
    });

    expect(systemPrompt).toContain("不提后续内容");
    expect(systemPrompt).toContain("续页直接讲正文");
    expect(userPrompt).toContain("图片画面");
    expect(userPrompt).toContain("引号内文字和书名号内作品名必须完整读出");
    expect(userPrompt).toContain("下一页的故事继续发展");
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

  it("uses eight nested frequency levels and filters unrelated source pages",()=>{
    for(let level=0;level<=7;level++){
      const pages=Array.from({length:7},(_,i)=>i);
      expect(pages.filter(i=>listeningDue(i,level,4))).toHaveLength(level);
    }
    expect(normalizeListening({recall:40,teaser:-1,experiments:["route","route"]})).toEqual({recall:7,teaser:0,experiments:["route"]});
    expect(relatedEvidence("字节码虚拟机执行程序",[{page:1,text:"海岸边有三棵树"}])).toBeUndefined();
  });

  it("spaces interventions across cached neighbors and suppresses a recently used source", () => {
    const candidates=[{page:31,text:"先前的引用"},{page:32,text:"另一条依据"}];
    const history=[{narratedPage:58,sourcePage:31}];
    expect(eligibleEvidence(59,candidates,history)).toEqual([]);
    expect(eligibleEvidence(56,candidates,history)).toEqual([]);
    expect(eligibleEvidence(64,candidates,history)).toEqual([candidates[1]]);
    expect(eligibleEvidence(58,candidates,history)).toEqual(candidates);
  });

  it("rejects a broad history aside on a page that turns to a family visit", () => {
    const page="鲁梅尔哈特团队改进反向传播，辛顿和学生研究手写邮编识别。周末父女逛车库市场，父亲捧起意大利皮包，用简单的英语讨价还价。";
    expect(relatedEvidence(page,[{page:44,text:"距离达特茅斯会议首次提出人工智能概念几十年后，人工智能领域取得了实用成就。"}])).toBeUndefined();
    expect(relatedEvidence("操作数栈弹出两个整数再压入相加的结果。",[{page:2,text:"操作数栈采用后进先出。"}])?.page).toBe(2);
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
    for (const [kind,future] of [
      ["lab","[P.84] 实验：用C语言编写一台字节码虚拟机。"],
      ["concept","[P.84] 字节码虚拟机也可以采用寄存器结构。"],
      ["unrelated","[P.84] 海獭在海边寻找贝壳。"],
    ] as const){
      for(let round=0;round<2;round++){
        const draft=await generateStorytellerNarrationStream({aiConfig,bookTitle:"执行指令",
          snapshot:{pageKey:"fixed:3",pageLabel:"4 / 120",chapterTitle:"",sectionIndex:3,totalSections:120,isLastPage:false,
            currentText:"字节码虚拟机执行加法指令时，从操作数栈弹出两个整数，再把和压回栈顶。",
            previousPages:[{page:2,text:"操作数栈采用后进先出的规则。"}],upcomingText:future},
          settings:{...DEFAULT_STORYTELLER_SETTINGS,persona:"mentor",perspective:"third",narrationLanguage:"zh",
            listening:{recall:7,teaser:7,experiments:[]},condensation:"focused"}});
        console.log("Listening sample",kind,round,draft.script);
        expect(draft.script).toMatch(/加法|相加|求和/);
        expect(draft.script).not.toMatch(/还记得第|先记住这一点|这也接上了第|第[二2]页/);
        if (draft.references?.some(r=>r.kind==="recall")) expect(draft.script).toMatch(/后进先出|先进后出|操作数栈/);
        if (kind!=="lab") expect(draft.script).not.toMatch(/动手.{0,6}实验|编写.{0,5}虚拟机/);
        if(kind==="unrelated")expect(draft.script).not.toMatch(/海獭|贝壳|第[六6]页/);
      }
    }
    for(const [mode,source,match] of [
      ["gloss","栈是一种后进先出的数据结构。",/先出|先拿|先取/],
      ["cause","因为阀门关闭，管道内的水流停止了。",/阀门/],
      ["contrast","栈采用后进先出，队列采用先进先出。",/队列/],
      ["route","先打开开关，再读取温度，最后记录读数。",/记录|记下|记住读数/],
      ["retrieval","海水蒸发留下盐粒。",/[？?]/],
    ] as const) {
      const draft=await generateStorytellerNarrationStream({aiConfig,bookTitle:"听读小练习",
        snapshot:{pageKey:"fixed:0",pageLabel:"1 / 1",chapterTitle:"",sectionIndex:0,totalSections:1,isLastPage:true,currentText:source,upcomingText:""},
        settings:{...DEFAULT_STORYTELLER_SETTINGS,persona:"mentor",condensation:"focused",narrationLanguage:"zh",
          listening:{recall:0,teaser:0,experiments:[mode]}}});
      console.log("Experimental draft",mode,draft.script);
      expect(draft.script).toMatch(match);
    }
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
  }, 300000);
});


describe("spoken page furniture", () => {
  it("salvages body after misplaced metadata and rejects metadata alone", () => {
    expect(parseStorytellerResponse("---SUMMARY---\n摘要文字。\n---HOOK---\n无\n---正文---\n开始讲真正的内容。").script)
      .toBe("开始讲真正的内容。");
    expect(() => parseStorytellerResponse("---SUMMARY---\n不能把这句念出来。\n---HOOK---\n无"))
      .toThrow(/without a body/);
  });
  it.each([
    ["第一推动丛书·综合系列 复杂 第80章 正文：现在回过头来看，获取信息需要额外做功。", "现在回过头来看，获取信息需要额外做功。"],
    ["[1] 第一推动丛书｜综合系列《复杂》第八十章 正 文: 测量需要能量。", "测量需要能量。"],
    ["《复杂》·信息（80 / 432）正文：测量需要能量。", "测量需要能量。"],
    ["第 80 页 本页原文：测量需要能量。", "测量需要能量。"],
    ["正文：西拉德提出了一个解释。", "西拉德提出了一个解释。"],
    ["第八十章 测量与信息\n西拉德提出了一个解释。", "第八十章 测量与信息\n西拉德提出了一个解释。"],
    ["第八十章讨论了测量与信息。", "第八十章讨论了测量与信息。"],
    ["图3.3 西拉德。脚注说明了原论文的发表时间。", "图3.3 西拉德。脚注说明了原论文的发表时间。"],
  ])("cleans %s", (input, expected) => expect(sanitizeSpokenScript(input)).toBe(expected));

  it.each([
    ["复杂｜第3章｜信息 1929年，西拉德解释了测量为何需要能量。", ["复杂 第 3 章 信息"], "", "1929年，西拉德解释了测量为何需要能量。"],
    ["Harbor Signals. The keeper replaced a cracked lens.", ["Harbor Signals"], "The keeper replaced a cracked lens.", "The keeper replaced a cracked lens."],
    ["Harbor Signals. The keeper replaced a cracked lens.", ["Harbor Signals"], "Harbor Signals。 The keeper replaced a cracked lens.", "Harbor Signals. The keeper replaced a cracked lens."],
    ["第一推动\n现在来看，获取信息需要额外做功。", ["第一推动"], "", "现在来看，获取信息需要额外做功。"],
  ])("uses layout evidence for %s", (script, margins, body, expected) =>
    expect(stripNarrationMargins(script, margins, body)).toBe(expected));
});
