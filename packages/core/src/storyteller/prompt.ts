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
      return "你是温柔有耐心的睡前伴读者，像家长陪孩子翻书讲故事，语气温馨自然有画面感。";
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
  if (mode === "off" || !hasUpcomingText) {
    return "伏笔：只讲本页与前文，不提后续内容。";
  }
  if (mode === "every-page") {
    return `伏笔：参考后${horizonPages}页，在末尾用1句隐晦卖关子勾起好奇，勿剧透结局。`;
  }
  return `伏笔：若后${horizonPages}页有明显转折或悬念，可顺带卖个关子（勿剧透），平淡则自然收尾。`;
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
      "全篇用第三人称间接叙述。你在给听众讲别人的经历，不能扮演书里的人；把原文的我、我们、我的分别落实到姓名、群体或身份。每个推断交代是谁推断，保留不确定性。不要编造所见、心理、对话。",
      "转述示范：原文「我叫阿宁。我猜船晚点了。」讲成「阿宁猜想，那艘船也许晚点了。」技术事实直接说明。",
    ] : []),
    getCondensationInstruction(input.settings.condensation),
    getForeshadowingInstruction(
      input.settings.foreshadowing,
      input.settings.spoilerHorizonPages,
      hasUpcoming,
    ),
    getLanguageInstruction(input.settings.narrationLanguage),
    ...(input.settings.promptPresets??[]).filter(p=>p.enabled&&p.text.trim()).map(p=>"读者风格偏好："+p.text.trim()),
    "规则：1)首句短，直接讲本页具体内容，禁用Markdown/括号动作/页码套话；2)忠实原文，说明书按事实讲，省略写作自评；无文字页简短过渡；3)正文结束后另起一行输出：",
    "---SUMMARY---",
    "40字内更新前情记忆",
    "---HOOK---",
    "15字内概括本页伏笔(无则留空)",
  ].join("\n");

  const parts: string[] = [
    `《${input.bookTitle || "书籍"}》${input.chapterTitle ? `·${input.chapterTitle}` : ""}（${input.pageLabel}${input.isFirstPage ? "·开篇" : ""}${input.isLastPage ? "·书末" : ""}）`,
  ];

  parts.push(input.settings.perspective === "third"
    ? "人称：以局外说书人客观转述。区分叙述者、作者和人物；按原文归属回忆、判断和猜测，保留不确定性。技术说明直接讲事实。勿虚构动机或对话。"
    : "人称：沿用书中叙述视角与人称。");

  if (input.runningSummary?.trim()) {
    parts.push(`前情：${input.runningSummary.trim()}`);
  }
  if (input.recentNarrationTail?.trim()) {
    parts.push(`上句衔接：${input.recentNarrationTail.trim()}`);
  }

  if (input.hasPageImages) {
    parts.push(
      `本页为图片画面，请识别图中文字与内容后口语讲述。${input.currentText.trim() ? `\n辅助文本：${input.currentText.trim()}` : ""}`,
    );
  } else {
    parts.push(`本页原文：\n${input.currentText.trim() || "（无文字页/插画页）"}`);
  }

  if (hasUpcoming && input.upcomingText?.trim()) {
    parts.push(`后文参考(仅卖关子用)：${input.upcomingText.trim()}`);
  }

  return {
    systemPrompt,
    userPrompt: parts.join("\n\n"),
  };
}
