/**
 * Storyteller Mode types — interactive AI page-by-page companion narration.
 */

export type StorytellerPersona = "bedtime" | "storyteller" | "mentor" | "custom";

export type StorytellerCondensation = "faithful" | "balanced" | "concise";

export type StorytellerForeshadowingMode = "off" | "occasional" | "every-page";

export type StorytellerNarrationLanguage = "auto" | "zh" | "en";

export type StorytellerPageInputMode = "text" | "smart" | "image";

export type StorytellerImageQuality = "low" | "medium" | "high";

export interface StorytellerSettings {
  /** Narrator persona style */
  persona: StorytellerPersona;
  /** Custom persona prompt used when persona === "custom" */
  customPersonaPrompt: string;
  /** How much the AI condenses vs preserves page details */
  condensation: StorytellerCondensation;
  /** Whether/how often the AI peeks ahead and plants a teaser / cliffhanger */
  foreshadowing: StorytellerForeshadowingMode;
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
  persona: "bedtime",
  customPersonaPrompt: "",
  condensation: "balanced",
  foreshadowing: "occasional",
  spoilerHorizonPages: 2,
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
  sourceCues?: Array<StorySourceCue | null>;
  updatedSummary: string;
  cliffhangerNote?: string;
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
  pageImages?: string[];
  /** Optional peek-ahead text from subsequent pages for foreshadowing */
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
  sourceCues?: Array<StorySourceCue | null>;
  /** Updated rolling memory after this page */
  updatedSummary: string;
  /** Short note describing any foreshadowing hook planted on this page */
  cliffhangerNote?: string;
  /** Source text excerpt for fallback/reference */
  sourceExcerpt: string;
  /** Exact prompt & timing metrics for transparency */
  promptPreview?: StorytellerPromptPreview;
  /** Whether this result came from persistent cache */
  fromCache?: boolean;
}

export type StorySourceCue = { text: string } | { top: number; bottom: number };
