import { defaultListening, normalizeListening, type ListeningSettings, type PageEvidence } from "./listening";
/**
 * Storyteller Mode types — interactive AI page-by-page companion narration.
 */

export type StorytellerPersona = "bedtime" | "storyteller" | "mentor" | "custom";

export const DETAIL_LEVELS = [
  ["expanded", "延伸详讲", "Extended", "沿原文展开，解释背景、术语、因果，可给一个明确标为类比的例子。约450至600字。", 1400],
  ["guided", "逐段导读", "Guided", "逐段解释，每段给出重点与上下文。约350至450字。", 1100],
  ["detailed", "细节详解", "Detailed", "解释关键细节和段落间关系。约280至350字。", 900],
  ["faithful", "忠实复述", "Faithful", "忠实复述，保留事件顺序和关键细节。约210至280字。", 720],
  ["narrative", "连贯讲述", "Narrative", "把主线讲连贯，保留一个代表性细节。约170至210字。", 600],
  ["balanced", "均衡", "Balanced", "均衡讲述本页重点与必要背景。约120至170字。", 480],
  ["focused", "重点导读", "Focused", "围绕两个重点，略去次要例子。约90至120字。", 380],
  ["concise", "简明", "Concise", "用三四句讲述主要内容。约65至90字。", 310],
  ["brief", "摘要", "Brief", "只讲最重要的因果或发现。约45至65字。", 240],
  ["gist", "十几秒要点", "Quick gist", "一至两句，约30至45个汉字或20至30个英文词，适合十几秒内讲完。", 180],
] as const;
export type StorytellerCondensation = typeof DETAIL_LEVELS[number][0];
export function detailLevel(value: StorytellerCondensation) {
  return DETAIL_LEVELS.find(level => level[0] === value) ?? DETAIL_LEVELS[5];
}

export type StorytellerForeshadowingMode = "off" | "occasional" | "every-page";

export type StorytellerNarrationLanguage = "auto" | "zh" | "en";

export type StorytellerPageInputMode = "text" | "smart" | "image";

export type StorytellerImageQuality = "low" | "medium" | "high";

export interface StorytellerSettings {
  promptPresets?:Array<{id:string;name:string;text:string;enabled:boolean}>;
  listening: ListeningSettings;
  /** Narrator persona style */
  perspective: "original" | "first" | "second" | "third";
  subtitleScale?: number;
  subtitleHeight?: number;
  panelOpacity: number;
  panelCollapsed: boolean;
  panelPosition: { x: number; y: number };
  persona: StorytellerPersona;
  /** Custom persona prompt used when persona === "custom" */
  customPersonaPrompt: string;
  /** How much the AI condenses vs preserves page details */
  condensation: StorytellerCondensation;
  /** Whether/how often the AI peeks ahead and plants a teaser / cliffhanger */
  foreshadowing: StorytellerForeshadowingMode;
  /** Include the immediately following page as context while narrating this page. */
  crossPageOverlap: boolean;
  /** How many upcoming pages ahead the AI can peek for foreshadowing (1-5) */
  spoilerHorizonPages: number;
  /** Page content input mode: text-only (default), smart (text fallback to image), or always image */
  pageInputMode: StorytellerPageInputMode;
  /** Screenshot compression quality when sending PDF page images */
  imageQuality: StorytellerImageQuality;
  /** Switch reader to double-page spread while in Storyteller mode (restored on exit) */
  preferDoublePageSpread: boolean;
  /** Show live teleprompter / subtitle dock */
  showSubtitles: boolean;
  highlightSource: boolean;
  /** Natural breath pause (ms) before flipping to the next page */
  pageTurnDelayMs: number;
  /** Pre-generate upcoming pages' scripts while the current page is playing */
  prefetchNextPage: boolean;
  /** How many pages ahead to prefetch (1-5) */
  prefetchCount: number;
  /** Output narration language */
  narrationLanguage: StorytellerNarrationLanguage;
}

export const DEFAULT_STORYTELLER_SETTINGS: StorytellerSettings = {
  listening: defaultListening,
  perspective: "original",
  panelOpacity: 1,
  panelCollapsed: false,
  panelPosition: { x: 0.5, y: 1 },
  persona: "bedtime",
  customPersonaPrompt: "",
  condensation: "balanced",
  foreshadowing: "occasional",
  crossPageOverlap: false,
  spoilerHorizonPages: 100,
  pageInputMode: "text",
  imageQuality: "low",
  preferDoublePageSpread: false,
  showSubtitles: true,
  highlightSource: true,
  pageTurnDelayMs: 500,
  prefetchNextPage: true,
  prefetchCount: 3,
  narrationLanguage: "auto",
};

export interface StorytellerBookMemory {
  bookId: string;
  /** Evolving summary of everything read so far in this session */
  runningSummary: string;
  /** Last 1-2 sentences spoken on the previous page for seamless verbal transition */
  recentNarrationTail: string;
  /** Key of the last narrated page */
  lastPageKey: string;
  /** Number of pages narrated with this memory */
  pagesReadCount: number;
  updatedAt: number;
}

export interface StorytellerPromptPreview {
  systemPrompt: string;
  userPrompt: string;
  pageImages?: string[];
  imageGroup?: string;
  imageCount: number;
  imageBytesApprox: number;
  estimatedInputChars: number;
  durationMs: number;
  firstSentenceMs?: number;
  fromCache?: boolean;
}

export interface StorytellerCachedPage {
  pageKey: string;
  pageLabel: string;
  script: string;
  speechSegments: string[];
  references?: Array<{sentence:number; page:number; text:string; kind:"recall"|"teaser"}>;
  sourceCues?: Array<StorySourceCue | null>;
  updatedSummary: string;
  cliffhangerNote?: string;
  sourceTail?: string;
  sourceExcerpt: string;
  promptPreview?: StorytellerPromptPreview;
  cachedAt: number;
}

export interface StorytellerPageSnapshot {
  /** Stable identifier for the current visible page / spread */
  pageKey: string;
  /** Human-readable page label, e.g. "第 12-13 页" or "Page 12" */
  pageLabel: string;
  /** Current chapter or section title */
  chapterTitle: string;
  /** Clean text extracted from the currently visible page(s) */
  currentText: string;
  /** Optional base64 image data URLs for scanned/image-only or screenshot-mode PDF pages */
  scanRegions?: ScanRow[][];
  marginLines?: string[];
  scanText?: string[];
  unassignedLines?: string[];
  pageImages?: string[];
  /** Adjacent page is context only; it remains separate from the narrated page. */
  adjacentPageImages?: string[];
  adjacentPageLabel?: string;
  adjacentPageText?: string;
  /** Optional peek-ahead text from subsequent pages for foreshadowing */
  previousSourceTail?: string;
  previousPages?: PageEvidence[];
  nearbyReferences?: Array<{ narratedPage:number; sourcePage:number }>;
  upcomingText: string;
  /** Whether the reader is currently on the last page/spread of the book */
  isLastPage: boolean;
  /** Zero-based section index */
  sectionIndex: number;
  /** Total sections in the book */
  totalSections: number;
}

export interface StorytellerNarrationResult {
  pageKey: string;
  pageLabel: string;
  /** Polished spoken script ready for TTS */
  script: string;
  /** Sentence segments split for live subtitle sync & TTS playback */
  speechSegments: string[];
  references?: Array<{sentence:number; page:number; text:string; kind:"recall"|"teaser"}>;
  sourceCues?: Array<StorySourceCue | null>;
  /** Updated rolling memory after this page */
  updatedSummary: string;
  /** Short note describing any foreshadowing hook planted on this page */
  cliffhangerNote?: string;
  /** Source text excerpt for fallback/reference */
  sourceTail?: string;
  sourceExcerpt: string;
  /** Exact prompt & timing metrics for transparency */
  promptPreview?: StorytellerPromptPreview;
  /** Whether this result came from persistent cache */
  fromCache?: boolean;
}

export type ScanRow = { x: number; y: number; w: number; h: number };
export type StorySourceCue = { text: string } | { top: number; bottom: number } | { rows: ScanRow[] };

/** Only settings which change the submitted page or narration instructions belong here. */
export function narrationCacheKey(bookId: string, settings: StorytellerSettings) {
  const listening = normalizeListening(settings.listening);
  const legacyTeaser = settings.foreshadowing === "off" ? 0 : settings.foreshadowing === "every-page" ? 7 : 3;
  const variant = listening.recall === 3 && listening.teaser === legacyTeaser && !listening.experiments.length ? [] : [listening];
  return JSON.stringify([bookId, "full-page-v10", settings.perspective, settings.persona,
    settings.persona === "custom" ? settings.customPersonaPrompt.trim() : "",
    ...(settings.promptPresets??[]).filter(p=>p.enabled&&p.text.trim()).map(p=>p.text.trim()), ...variant, settings.condensation, settings.narrationLanguage, settings.foreshadowing,
    settings.foreshadowing === "off" ? 0 : settings.spoilerHorizonPages,
    settings.pageInputMode, settings.imageQuality,
    ...(settings.crossPageOverlap ? ["adjacent-page-context"] : [])]);
}
