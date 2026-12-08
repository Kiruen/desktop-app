import { detailLevel } from "./types";
import type {
  StorytellerCondensation,
  StorytellerForeshadowingMode,
  StorytellerNarrationLanguage,
  StorytellerPersona,
  StorytellerSettings,
} from "./types";

export interface StorytellerPromptInput {
  bookTitle: string;
  chapterTitle?: string;
  pageLabel: string;
  currentText: string;
  hasPageImages?: boolean;
  adjacentPageText?: string;
  adjacentPageLabel?: string;
  upcomingText?: string;
  runningSummary?: string;
  recentNarrationTail?: string;
  isFirstPage?: boolean;
  isLastPage?: boolean;
  settings: StorytellerSettings;
}

function getPersonaInstruction(persona: StorytellerPersona, customPrompt: string): string {
  switch (persona) {
    case "bedtime":
      return "你是睡前伴读者，像家长陪孩子翻书，温柔地讲出画面。";
    case "storyteller":
      return "你是生动传神的说书人，边翻大书边讲，有节奏起伏和画面感。";
    case "mentor":
      return "你是亲切通透的领读人，把书面语讲成自然好懂的口语并抓牢重点。";
    case "custom":
      return customPrompt.trim() || "你是自然生动的AI伴读者，边翻书边口语讲述每页内容。";
  }
}

function getCondensationInstruction(condensation: StorytellerCondensation): string {
  return detailLevel(condensation)[3];
}

function getForeshadowingInstruction(
  mode: StorytellerForeshadowingMode,
  horizonPages: number,
  hasUpcomingText: boolean,
): string {
  if (mode === "off") return "只讲本页，不提后续内容。";
  if (!hasUpcomingText) {
    return "伏笔：讲清本页，只有额外给出后文依据时才可埋线。";
  }
  if (mode === "every-page") {
    return `伏笔：后${horizonPages}页有具体解答才留问。`;
  }
  return `后${horizonPages}页有实质转折才留伏笔。`;
}

function getLanguageInstruction(lang: StorytellerNarrationLanguage): string {
  switch (lang) {
    case "zh":
      return "语言：简体中文口语。";
    case "en":
      return "Language: Natural spoken English.";
    case "auto":
      return "语言：跟随原书语言。";
  }
}

/**
 * Build ultra-compact prompts optimized for fast local LLM inference (<5s TTFT)
 * while preserving cross-page memory and optional foreshadowing.
 */
export function buildStorytellerPrompts(input: StorytellerPromptInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const hasUpcoming = Boolean(input.upcomingText?.trim()) && input.settings.foreshadowing !== "off";

  const systemPrompt = [
    getPersonaInstruction(input.settings.persona, input.settings.customPersonaPrompt),
    ...(input.settings.perspective === "third" ? [
      "全篇第三人称。把我落实到原叙述者，猜测保留归属与不确定性。人物换场时重新点名；不明确的身份用原称呼。",
    ] : []),
    "像对朋友说话。用具体人物或操作做主语，讲清发现经过。观点换人才点名，少用作者指出、分析、补充。",
    getCondensationInstruction(input.settings.condensation),
    getForeshadowingInstruction(
      input.settings.foreshadowing,
      input.settings.spoilerHorizonPages,
      hasUpcoming,
    ),
    getLanguageInstruction(input.settings.narrationLanguage),
    ...(input.settings.promptPresets??[]).filter(p=>p.enabled&&p.text.trim()).map(p=>"读者风格偏好："+p.text.trim()),
    "通读全页。正文每一级标题逐字读出，按原顺序；开头用一两句交代事实。页眉页脚的书名、章名和页码跳过。续页直接讲正文，保留图表与注释。普通正文用口语转述，禁止逐字照抄整段；原文引语、引号内文字和书名号中的作品名必须完整读出。正文不用Markdown或舞台指令。另起行：",
    "---SUMMARY---",
    "40字内更新前情记忆",
    "---HOOK---",
    "15字内概括本页伏笔(无则留空)",
  ].join("\n");

  const parts: string[] = [
    `定位信息（不要念出）：书名《${input.bookTitle || "书籍"}》，位置 ${input.pageLabel}${input.chapterTitle ? `，目录项 ${input.chapterTitle}` : ""}。目录项与页码不能证明正文新开一章。`,
  ];

  parts.push(input.settings.perspective === "third"
    ? "人称：客观转述。技术说明直接讲事实。"
    : input.settings.perspective === "first"
      ? "人称：以第一人称讲述。自述只说原文中叙述者亲历的事，其他人的经历交代归属；说明文用我们一起看、动手试的视角，说清具体做法。"
      : input.settings.perspective === "second"
        ? "人称：向听众用第二人称讲述。用你能观察到的动作、问题或对照带入，人物经历仍归本人；避免句句以你开头。"
        : "人称：沿用书中叙述视角与人称。");

  if (input.runningSummary?.trim()) {
    parts.push(`前情：${input.runningSummary.trim()}`);
  }
  if (input.recentNarrationTail?.trim()) {
    parts.push(`刚刚已经说完（请勿再讲或当作本页事实）：${input.recentNarrationTail.trim()}`);
  }

  if (input.hasPageImages) {
    parts.push(
      `本页为图片画面，请用说书口语讲述（普通叙述不要逐句照念；图中的直接引语、引号内文字和书名号内作品名必须完整读出；不要带括号英文注记或脚注符号）。${input.currentText.trim() ? `\n辅助文本：${input.currentText.trim()}` : ""}`,
    );
  } else {
    parts.push(`请根据以下本页原文，用口语重新讲给听众（普通叙述避免逐字照搬；直接引语、引号内文字和书名号内作品名必须完整读出）：\n${input.currentText.trim() || "（无文字页/插画页）"}`);
  }

  if (input.adjacentPageText?.trim()) {
    const label = input.adjacentPageLabel ? `（${input.adjacentPageLabel}）` : "";
    parts.push(`紧邻下一页${label}上下文，仅用于理解本页衔接；讲稿仍只讲当前页，不提前完整讲下一页：\n${input.adjacentPageText.trim()}`);
  }

  if (hasUpcoming && input.upcomingText?.trim()) {
    parts.push(`后文参考(仅卖关子用)：${input.upcomingText.trim()}`);
  }

  return {
    systemPrompt,
    userPrompt: parts.join("\n\n"),
  };
}
