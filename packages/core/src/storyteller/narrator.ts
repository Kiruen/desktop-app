import {logTurn} from "./history";
import { listeningDue, listeningExperiments, normalizeListening, eligibleEvidence, recallQuestion, markedReference, relatedEvidence } from "./listening";
import { detailLevel } from "./types";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { ollamaNarration } from "../ai/ollama";
import { createChatModel, resolveActiveEndpoint } from "../ai/llm-provider";
import type { AIConfig } from "../types";
import { buildStorytellerPrompts } from "./prompt";
import type {
  ScanRow,
  StorySourceCue,
  StorytellerBookMemory,
  StorytellerNarrationResult,
  StorytellerPageSnapshot,
  StorytellerPromptPreview,
  StorytellerSettings,
} from "./types";

const MAX_UPCOMING_TEXT_CHARS = 7200;
const MAX_SUMMARY_CHARS = 240;
const DEFAULT_STREAM_TIMEOUT_MS = 45_000;

function createLinkedAbortController(
  externalSignal?: AbortSignal,
  timeoutMs = DEFAULT_STREAM_TIMEOUT_MS,
): { signal: AbortSignal; bump: () => void; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const armTimer = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(
        new Error(`Storyteller LLM request timed out after ${Math.round(timeoutMs / 1000)}s`),
      );
    }, timeoutMs);
  };

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  armTimer();

  return {
    signal: controller.signal,
    bump: () => {
      if (!controller.signal.aborted) armTimer();
    },
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      externalSignal?.removeEventListener("abort", onExternalAbort);
    },
  };
}

// Remove narration scaffolding only when the following clause describes an objective operation.
// Personal recollections, disputed opinions, quotations and reported claims retain attribution.
const TECHNICAL_FRAME = /(^|[。！？\n]\s*)(?:(?:接着|随后|接下来|最后)[，,]?\s*)?(?:(?:作者|笔者|书中)(?:指出|分析|解释|强调|说明|补充|表示|总结|提到|介绍|列举|举例说明)|最后指出)[，,:：]\s*(?=(?:[^。！？“”\n]{0,22})(?:字节|算法|函数|数据|指令|逻辑|阶段|结构|变量|对象|执行|接口|程序|加载|虚拟机|格式|类型|数组|操作|编码|实现|计算|Java|class|Main))/gu;
const PAGE_WRAPPER = /(^|[。！？\n]\s*)(?:(?:[\p{L}\p{N}·｜|《》\s]{0,48}丛书[^。！？\n:：]{0,64}|《[^》\n]{1,60}》[^。！？\n:：]{0,40})\s*|(?:[\p{L}\p{N}·｜|《》 \t]{0,32})第\s*[\d一二三四五六七八九十百零〇]+\s*[页章]\s*)?(?:正\s*文|本页原文)\s*[:：]\s*/gu;
/**
 * Remove reasoning blocks and markdown formatting artifacts that should never be spoken by TTS.
 */
export function sanitizeSpokenScript(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/gi, "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/[*_`#>~]/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\[[^\]]{1,24}\]/g, "")
    .replace(TECHNICAL_FRAME, "$1")
    .replace(PAGE_WRAPPER, "$1")
    .replace(/（(?:轻笑|停顿|叹气|压低声音|语气上扬|微笑)[^）]{0,16}）/g, "")
    .replace(/\((?:laughs?|pause|sighs?|whispers?|chuckles?)[^)]{0,20}\)/gi, "")
    .replace(/\n{2,}/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function marginKey(text: string) {
  return text.toLowerCase().replace(/[\p{P}\p{S}\s]/gu, "");
}

export function stripNarrationMargins(script: string, lines: string[], body: string) {
  const bodyKey = marginKey(body);
  const margins = lines.map(marginKey).filter(key => key.length >= 2 && !bodyKey.includes(key));
  if (!margins.length) return script;
  let changed = false;
  const pieces = script.split(/(?<=[。！？!?；;…\n])|(?<=\.)\s+/u);
  const kept = pieces.map(piece => {
    const match = margins.find(key => marginKey(piece).startsWith(key));
    if (!match) return piece;
    const chars = Array.from(piece);
    let cut = 0;
    while (cut < chars.length && marginKey(chars.slice(0, cut).join("")).length < match.length) cut++;
    const remainder = chars.slice(cut).join("");
    if (/^[\p{L}\p{N}]/u.test(remainder) && /[a-z0-9]$/i.test(match)) return piece;
    changed = true;
    // A margin fused to the first paragraph can share its source citation.
    const tail = remainder.replace(/^[\s|｜:：\-]+(?:正\s*文\s*[:：]\s*)?/u, "");
    if (/^[\s|｜:：\-]+[\d\p{Script=Han}]/u.test(remainder) || /^\s*[:：]\s*\S/u.test(remainder)) return tail;
    return "";
  });
  return changed ? kept.map(piece => piece.trim()).filter(Boolean).join(" ") : script;
}

/**
 * Split narration script into smooth TTS sentence chunks for live subtitle sync.
 */
export function splitStorytellerSpeech(script: string): string[] {
  const normalized = sanitizeSpokenScript(script);
  if (!normalized) return [];

  const rawPieces = normalized
    .split(/(?<=[。！？!?；;…\n])|(?<=\.)\s+/)
    .map((piece) => piece.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  if (rawPieces.length === 0) return [normalized];

  const merged: string[] = [];
  for (const piece of rawPieces) {
    const prev = merged[merged.length - 1];
    if (prev && (prev.length < 10 || piece.length < 6) && prev.length + piece.length <= 160) {
      merged[merged.length - 1] =
        `${prev}${/[\u4e00-\u9fff。！？；，、…]$/.test(prev) ? "" : " "}${piece}`;
    } else {
      merged.push(piece);
    }
  }

  return merged;
}

/**
 * Extract the last 1-2 sentences of a spoken script to feed as verbal continuity into the next page.
 */
export function extractNarrationTail(script: string, maxChars = 120): string {
  const segments = splitStorytellerSpeech(script);
  if (segments.length === 0) return "";
  if (segments.length === 1) return segments[0].slice(-maxChars);
  const lastTwo = segments.slice(-2).join(" ");
  return lastTwo.length <= maxChars ? lastTwo : segments[segments.length - 1].slice(-maxChars);
}

export interface ParsedStorytellerOutput {
  script: string;
  updatedSummary: string;
  cliffhangerNote?: string;
}

const BODY_DELIMITER = /(?:^|\n)\s*(?:---\s*(?:正文|NARRATION)\s*---|正文\s*[:：])\s*/i;
const INTERNAL_DELIMITER = /---(?:SUMMARY|HOOK)---/i;
const MALFORMED_NARRATION = "Storyteller model returned metadata before narration without a body.";

function visibleNarration(raw: string) {
  const body = BODY_DELIMITER.exec(raw);
  const content = body ? raw.slice(body.index + body[0].length) : raw;
  return content.split(INTERNAL_DELIMITER)[0];
}

function extractFirstJsonObject(text: string): string | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text.trim();

  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  return candidate.slice(start, end + 1);
}

/**
 * Parse LLM response into structured script + updated memory.
 * Supports both the fast delimiter format (`---SUMMARY---` / `---HOOK---`)
 * and JSON responses.
 */
export function parseStorytellerResponse(
  rawText: string,
  previousSummary = "",
  fallbackCurrentText = "",
): ParsedStorytellerOutput {
  const withoutThink = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/gi, "")
    .trim();

  if (/^\s*---(?:SUMMARY|HOOK)---/i.test(withoutThink)) {
    const script = sanitizeSpokenScript(visibleNarration(withoutThink));
    if (!script) throw new Error(MALFORMED_NARRATION);
    return { script, updatedSummary: previousSummary };
  }

  // 1. Fast delimiter format: spoken script first, followed by ---SUMMARY--- / ---HOOK---
  const summaryIdx = withoutThink.indexOf("---SUMMARY---");
  if (summaryIdx !== -1) {
    const rawScript = withoutThink.slice(0, summaryIdx).trim();
    const tail = withoutThink.slice(summaryIdx + "---SUMMARY---".length);
    const hookIdx = tail.indexOf("---HOOK---");
    const rawSummary = (hookIdx !== -1 ? tail.slice(0, hookIdx) : tail).trim();
    const rawHook = hookIdx !== -1 ? tail.slice(hookIdx + "---HOOK---".length).trim() : "";

    const script = sanitizeSpokenScript(rawScript);
    if (script) {
      const cleanedHook = rawHook.replace(/^(?:无|none|null|-)\s*$/i, "").trim();
      return {
        script,
        updatedSummary: (rawSummary || previousSummary).slice(0, MAX_SUMMARY_CHARS),
        cliffhangerNote: cleanedHook || undefined,
      };
    }
  }

  // 2. JSON fallback (if model returned JSON)
  const jsonCandidate = extractFirstJsonObject(withoutThink);
  if (jsonCandidate) {
    try {
      const parsed = JSON.parse(jsonCandidate) as Record<string, unknown>;
      const rawScript =
        typeof parsed.script === "string"
          ? parsed.script
          : typeof parsed.narration === "string"
            ? parsed.narration
            : "";
      const script = sanitizeSpokenScript(rawScript);
      const rawSummary =
        typeof parsed.updated_summary === "string"
          ? parsed.updated_summary
          : typeof parsed.updatedSummary === "string"
            ? parsed.updatedSummary
            : "";
      const cliffhanger =
        typeof parsed.cliffhanger_note === "string"
          ? parsed.cliffhanger_note.trim()
          : typeof parsed.cliffhangerNote === "string"
            ? parsed.cliffhangerNote.trim()
            : "";

      if (script) {
        return {
          script,
          updatedSummary: (rawSummary.trim() || previousSummary).slice(0, MAX_SUMMARY_CHARS),
          cliffhangerNote: cliffhanger || undefined,
        };
      }
    } catch {
      // Fall through to plain-text recovery
    }
  }

  // 3. Plain-text fallback
  const plainScript = sanitizeSpokenScript(withoutThink);
  if (plainScript) {
    const compactSnippet = fallbackCurrentText.replace(/\s+/g, " ").trim().slice(0, 100);
    const mergedSummary = [previousSummary.trim(), compactSnippet]
      .filter(Boolean)
      .join(" ")
      .slice(-MAX_SUMMARY_CHARS);
    return {
      script: plainScript,
      updatedSummary: mergedSummary,
    };
  }

  throw new Error("Storyteller model returned an empty narration script.");
}

function extractMessageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part) {
          return String((part as { text?: unknown }).text ?? "");
        }
        return "";
      })
      .join("");
  }
  return "";
}

function estimateImageBytes(dataUrls?: string[]): number {
  if (!dataUrls?.length) return 0;
  return dataUrls.reduce((acc, url) => acc + Math.round((url.length * 3) / 4), 0);
}

export function narrationCues(raw: string, segments: string[], blocks: string[], scanRegions?: ScanRow[][], scanText?: string[]): Array<StorySourceCue | null> {
  const body = visibleNarration(raw.replace(/<think>[\s\S]*?<\/think>/gi, ""));
  const markers = [...body.matchAll(/\[(\d+|y\d{1,3}-\d{1,3})\]/g)];
  const normalize = (text: string) => sanitizeSpokenScript(text).replace(/\s/g, "");
  let cursor = 0;
  const spoken = normalize(body);
  const regions = markers.map(marker => {
    const tag = marker[1];
    let cue: StorySourceCue | null = null;
    if (scanRegions?.length) {
      const rows = scanRegions[Number(tag) - 1];
      if (rows?.length) cue = { rows };
    } else if (tag.startsWith("y")) {
      const [top, bottom] = tag.slice(1).split("-").map(Number);
      if (top >= 0 && bottom <= 100 && top < bottom) cue = { top, bottom };
    } else if (blocks[Number(tag) - 1]) cue = { text: blocks[Number(tag) - 1] };
    return { offset: normalize(body.slice(0, marker.index)).length, cue };
  });
  return segments.map(segment => {
    const text = normalize(segment);
    const index = spoken.indexOf(text, cursor);
    if (index < 0) return null;
    cursor = index + text.length;
    const cited = regions.filter(region => region.offset <= index).pop();
    if (cited && !cited.cue) return null;
    const sources = scanRegions?.length ? scanText : blocks;
    if (sources?.some(Boolean) && (!cited?.cue || scanRegions?.length)) {
      const grams = (value: string) => {
        const chars = value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
        return new Set(Array.from({ length: Math.max(0, chars.length - 1) }, (_, i) => chars.slice(i, i + 2)));
      };
      const query = grams(segment);
      const ranked = sources.map((source, i) => {
        const matches = [...grams(source)].filter(gram => query.has(gram)).length;
        return { i, matches };
      }).sort((a,b) => b.matches - a.matches);
      if (ranked[0].matches >= 3 && ranked[0].matches >= (ranked[1]?.matches ?? 0) + 2) {
        return scanRegions?.length ? { rows: scanRegions[ranked[0].i] } : { text: blocks[ranked[0].i] };
      }
    }
    return cited?.cue ??
      (!markers.length && blocks.length === 1 ? { text: blocks[0] } : null);
  });
}

function evidenceOverlap(left:string,right:string) {
  const words=(value:string)=>{
    const tokens=new Set<string>();
    for(const [word] of value.toLowerCase().matchAll(/[a-z0-9]+|[\u3400-\u9fff]+/g)) {
      if (/^[a-z0-9]/.test(word)) tokens.add(word);
      else for(let pos=1;pos<word.length;pos++) tokens.add(word.slice(pos-1,pos+1));
    }
    return tokens;
  };
  const query=words(left);
  return [...words(right)].filter(token=>query.has(token)).length;
}

export function pageReviewReasons(blocks: string[], script: string, previous: string) {
  if (blocks.join("").length < 320) return [];
  const facts = blocks.filter(block => block.length > 12);
  const tail = facts.slice(-2).join("");
  const reasons: string[] = [];
  if (tail && evidenceOverlap(script, tail) < 4) reasons.push("页末是否换了场景或人物？若有重要新动作而初稿未讲，可补一句。");
  if (/(?:出生|长大|祖籍|定居|迁往)/u.test(tail) || /(?:祖父|外祖父|祖母|外祖母)/u.test(script)) {
    reasons.push("核对每个人的身份、所做的事，以及出生、成长或迁移的地点。");
  }
  if (/(?:因此|受此影响|原因|这让|于是|终于|意识到|导致|深受|由此|推断)/u.test(script)) {
    reasons.push("相邻事件是否被拼成因果？保留原文中的猜测，把具体人物的想法归还给本人。");
  }
  if (previous && script.slice(0, 100).length > 12 && evidenceOverlap(script.slice(0, 100), previous) >= 9) {
    reasons.push("将已讲过的上页收尾与本页的新动作区分开，不重复同一场面。");
  }
  return reasons;
}

interface GroundedEdit { sentence: number; source: number; text: string }

/** Accept only small, source-linked corrections. The already spoken lead and references stay fixed. */
export function groundedEdits(response: string, sources: string[], segments: string[], protectedSentences: Set<number>) {
  const edits = new Map<number, GroundedEdit>();
  for (const line of response.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s*[|｜]\s*(\d+)\s*[|｜]\s*(.+)$/.exec(line);
    if (!match) continue;
    const sentence = Number(match[1]) - 1, source = Number(match[2]) - 1;
    const text = sanitizeSpokenScript(match[3]);
    if (sentence < 0 || sentence > segments.length || protectedSentences.has(sentence) ||
        !sources[source] || text.length > 190 || /[|｜]/.test(text) ||
        evidenceOverlap(text, sources[source]) < 2) continue;
    edits.set(sentence, { sentence, source, text });
  }
  return [...edits.values()].sort((a,b) => a.sentence - b.sentence);
}

export interface GenerateStorytellerNarrationParams {
  aiConfig: AIConfig;
  bookTitle: string;
  snapshot: StorytellerPageSnapshot;
  memory?: StorytellerBookMemory | null;
  settings: StorytellerSettings;
  signal?: AbortSignal;
  /** Maximum request duration in ms before aborting with a clear timeout error */
  timeoutMs?: number;
  priority?: "foreground" | "background";
  /** Called as soon as the first spoken sentence is ready during streaming */
  onFirstSentence?: (firstSentence: string, cue?: StorySourceCue | null) => void;
  /** Called incrementally as the spoken script streams in */
  onPrompt?: (preview: StorytellerPromptPreview) => void;
  onDispatched?: (queuedMs: number) => void;
  onScriptStream?: (partialScript: string) => void;
}

// Consecutive table rows with exactly the same value can share the value. Keep every
// original label (including leading zeros), every distinct value and their order.
function compactRepeatedRows(text: string) {
  const lines = text.split("\n");
  const result: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const row = /^([^:：]{1,40})([:：]\s*)(.+)$/.exec(lines[i]);
    if (!row) { result.push(lines[i]); continue; }
    const labels = [row[1]];
    let end = i + 1;
    while (end < lines.length) {
      const next = /^([^:：]{1,40})([:：]\s*)(.+)$/.exec(lines[end]);
      if (!next || next[2] !== row[2] || next[3] !== row[3]) break;
      labels.push(next[1]);
      end++;
    }
    if (labels.length < 3) { result.push(lines[i]); continue; }
    result.push(labels.join(" / ") + row[2] + row[3]);
    i = end - 1;
  }
  return result.join("\n");
}

/** Join layout line wraps before numbering evidence. Preserve lists, code and table rows. */
export function narrationSourceBlocks(text: string): string[] {
  const structured = /^(?:\s|[-*•]\s|\d+[.)、]\s*|[\w .:-]+[{};]\s*$|[^:：]{1,40}[:：]\s*\d|第.{1,6}[章节]\s*$)/u;
  const paragraphs: string[] = [];
  let pending = "";
  for (const line of text.replace(/\r/g, "").split("\n")) {
    const current = line.trim();
    if (!current || structured.test(line) || !pending || /[。！？!?；;：:”“"]$/u.test(pending)) {
      if (pending) paragraphs.push(pending);
      pending = current;
    } else {
      const space = /[a-z0-9]$/i.test(pending) && /^[a-z0-9]/i.test(current) ? " " : "";
      pending += space + current;
    }
    if (current && structured.test(line)) {
      paragraphs.push(pending);
      pending = "";
    }
  }
  if (pending) paragraphs.push(pending);
  return paragraphs.flatMap(part => part.match(/[^。！？!?]*[。！？!?]+[”’」]?|[^。！？!?]+$/gu) ?? [])
    .flatMap(sentence => sentence.split(/(?<=\.)\s+(?=[A-Z])/u)).map(part => part.trim()).filter(Boolean);
}

function buildPreparedRequest(params: GenerateStorytellerNarrationParams, retry: boolean) {
  const { bookTitle, snapshot, memory, settings } = params;
  const edgeLines = new Set(snapshot.marginLines?.map(marginKey));
  const trimmedCurrent = snapshot.currentText.split("\n")
    .filter(line => !edgeLines.delete(marginKey(line))).join("\n").trim();
  const trimmedUpcoming = snapshot.upcomingText.trim().slice(0, MAX_UPCOMING_TEXT_CHARS);
  const hasPageImages = Boolean(snapshot.pageImages && snapshot.pageImages.length > 0);
  const adjacentPageText = snapshot.adjacentPageText?.trim().slice(0, 1800) ?? "";
  const requestImages = [...(snapshot.pageImages ?? []), ...(snapshot.adjacentPageImages ?? [])];

  const compactSource = compactRepeatedRows(trimmedCurrent);
  const recognized = !trimmedCurrent && !snapshot.scanRegions?.length ? snapshot.scanText?.join("\n").trim() : "";
  const sourceBlocks = narrationSourceBlocks(trimmedCurrent || recognized || "");
  const numbered = sourceBlocks.map((block, i) => "[" + (i + 1) + "] " + block).join("\n");
  const openingLines = trimmedCurrent.split("\n", 4).map(line => line.trim()).filter(Boolean);
  const headingCandidates: string[] = [];
  for (const line of openingLines.slice(0, -1)) {
    if (line.length > 72 || /[|｜]/u.test(line) ||
        !/^(?:chapter\s+\d+\s*[:：.]?\s+\S|第\s*[\d一二三四五六七八九十百]+\s*[章节]\s*\S|\d+(?:\.\d+)+\s+\p{L})/iu.test(line)) break;
    headingCandidates.push(line);
  }
  const listening=normalizeListening(settings.listening);
  const topic=trimmedCurrent || snapshot.scanText?.join(" ") || "";
  const futurePages=[...trimmedUpcoming.matchAll(/\[P\.(\d+)\]\s*([^\[]+)/g)].map(m=>({page:Number(m[1]),text:m[2]})).filter(p=>p.page>=snapshot.sectionIndex+11 && p.page<=snapshot.totalSections);
  const recall=listeningDue(snapshot.sectionIndex,listening.recall,1) ? relatedEvidence(topic,eligibleEvidence(snapshot.sectionIndex+1,(snapshot.previousPages ?? []).filter(p=>p.page>0 && p.page<=snapshot.sectionIndex),snapshot.nearbyReferences)) : undefined;
  const teaser=!recall && !snapshot.isLastPage && settings.foreshadowing!=="off" && listeningDue(snapshot.sectionIndex,listening.teaser,4) ? relatedEvidence(topic.split(/[。！？!?\n]/).filter(s=>s.trim()).slice(-2).join("。"),eligibleEvidence(snapshot.sectionIndex+1,futurePages,snapshot.nearbyReferences)) : undefined;
  const enabled=listeningExperiments.filter(([id])=>listening.experiments.includes(id));
  const experiment=enabled[snapshot.sectionIndex % Math.max(1,enabled.length)];
  const { systemPrompt, userPrompt: basePrompt } = buildStorytellerPrompts({
    bookTitle,
    chapterTitle: snapshot.chapterTitle,
    pageLabel: snapshot.pageLabel,
    currentText: snapshot.scanRegions?.length ? compactSource : numbered,
    hasPageImages,
    adjacentPageText,
    adjacentPageLabel: snapshot.adjacentPageLabel,
    upcomingText: "",
    runningSummary: memory?.runningSummary?.slice(0, MAX_SUMMARY_CHARS),
    recentNarrationTail: memory?.recentNarrationTail,
    isFirstPage: !memory || memory.pagesReadCount === 0,
    isLastPage: snapshot.isLastPage,
    settings,
  });

  const chinese = settings.narrationLanguage === "zh" || (settings.narrationLanguage === "auto" && /[\u3400-\u9fff]/.test(topic));
  const listeningPrompt = [
    experiment?.[3],
    recall ? "可选前文材料："+recall.text+"。只在讲到本页这句时考虑它："+recall.anchor+"。若它补足了听众此刻需要的原因、人物关系或具体做法，就在相关句中自然带出，句首另标[R]。如果只是同一大主题、重复常识或正文已转场，直接略去。" : "",
    teaser ? "可选后文材料："+teaser.text+"。本页最后的具体问题要能从这段后文得到新的解答，才可以留一句顺口的疑问，句首另标[T]。不泄露答案，不报页数，已经讲清楚就收住。" : "",
    "页码与来源标记留给界面。普通正文用说书口语转述，不逐字复读整段；原文中的直接引语、引号内文字和书名号内作品名必须完整读出，可按自然停顿分句。语气随人物、材料和情境变化；别用主持人串场套语，别给平静的叙述硬添戏。",
  ].filter(Boolean).join("\n");
  const otherLines = snapshot.unassignedLines?.join("\n").trim();
  const imageGuide = (snapshot.pageImages?.length ?? 0) > 1
    ? "\n首图是全页，后面的局部图依次从左到右、从上到下；重叠部分只读一次，来源编号以首图为准。" : "";
  const adjacentImageGuide = (snapshot.adjacentPageImages?.length ?? 0) > 0
    ? `\n最后${snapshot.adjacentPageImages?.length}张附图是${snapshot.adjacentPageLabel || "紧邻下一页"}，只作上下文，当前讲稿仍只讲本页。`
    : "";
  const sourcePrompt = basePrompt + imageGuide + adjacentImageGuide + (otherLines ? "\n画面补充文字：\n" + otherLines : "") + (listeningPrompt ? "\n"+listeningPrompt : "") + (snapshot.scanRegions?.length
    ? "\n图左蓝色编号对应原文段落。每句前标来源编号，如[3]。普通叙述用自己的话讲；原文引语、引号内文字和书名号中的作品名完整读出，不得略过；伏笔或无法定位标[0]。" +
      (snapshot.scanText?.some(Boolean) ? "\n段落索引：\n" + snapshot.scanText.map((text, i) =>
        text ? "[" + (i + 1) + "] " + text : "").filter(Boolean).join("\n") : "")
    : hasPageImages && !sourceBlocks.length
    ? "\n每句前标注画面中对应段落的纵向百分比，如[y12-18]。普通叙述用自己的话讲；图中原文引语、引号内文字和书名号作品名完整读出；过渡或伏笔标[0]。"
    : "\n每句前标来源编号，如[1]。普通叙述用自己的话转述；原文引语、引号内文字和书名号作品名完整读出；过渡或伏笔标[0]。");
  // A comparison, demonstration or unexpected result often contains the evidence for a discovery.
  const biographicalFact = sourceBlocks.find(block => block.length <= 220 && (
    /出生|生于|原籍|出生地|was born|grew up/i.test(block) &&
    /长大|成长|迁|定居|家乡|grew up|moved/i.test(block)
  ));
  const demonstration = sourceBlocks.find(block => block.length <= 220 && (
    /(?:同样|相同|同一|分别|两个|两台).{0,60}(?:不同|相反|一样|一致|结果)|(?:并排|对照|演示).{0,65}(?:输入|输出|测量|确实)/u.test(block) ||
    /(?:same input|side by side|compared).{0,80}(?:different|result|showed)/i.test(block)
  ));
  const continuation = snapshot.previousSourceTail?.trim();
  const priorSource = continuation ? "\n上页原文末段，仅用来辨认本页断句、人物与数值对应关系，勿重讲：" + continuation : "";
  const sceneCoverage = sourceBlocks.length >= 6 && ["expanded","guided","detailed","faithful","narrative","balanced"].includes(settings.condensation)
    ? "\n按本页顺序各挑一件事讲。开头、中段、结尾若换人或换场，分别说清他做了什么。最后几个编号若另起话题，留一句具体交代。保留数字和动作的主人。"
    : "";
  const headingGuide = chinese
    ? "\n用标题在正文中的位置、版式、下文是否另起一节，以及上页是否已经在讲同一件事来判断。只有有新章或小节的原文证据才念标题。目录章名、书名、丛书标志（如‘第一推动’）、页码和‘正文：’等输入标签仅供定位，不能当开场。续页从第一个事实、故事或图表直接讲；保留有内容的图注和脚注。"
    : "\nUse layout, the following paragraph and previous-page continuity to decide whether a title opens a new section. Read genuine body headings in order. Book names, series logos, navigation titles, folios and source labels are context only. On a continuation page start directly with the first body fact, event or figure. Keep substantive captions and footnotes.";
  const userPrompt = sourcePrompt + priorSource + sceneCoverage + headingGuide +
    (headingCandidates.length ? "\n正文开头的编号标题候选（已排除页边文字；若开启本页正文，逐个保留完整题名）：\n" + headingCandidates.join("\n") : "") +
    (retry ? "\n上次先输出了摘要标签。这次从实际讲述第一句开始，讲完才输出摘要和伏笔。不要给讲稿加栏目名称。" : "") +
    (settings.narrationLanguage === "en" ? "\nWrite all narration in English. Keep the printed wording of genuine headings in English." : "") +
    (biographicalFact ? "\n这段身世变化是本页主线之一，保留两个地点和它们分别指什么：" + biographicalFact : "") +
    (demonstration ? "\n讲清这个发现是通过什么对照得出的：" + demonstration : "") +
    (settings.persona === "custom" ? "\n读者要求：" + settings.customPersonaPrompt.trim() : "");
  const humanMessage = requestImages.length > 0
    ? new HumanMessage({
        content: [
          { type: "text", text: userPrompt },
          ...requestImages.map((url) => ({
            type: "image_url" as const,
            image_url: { url },
          })),
        ],
      })
    : new HumanMessage(userPrompt);

  return {
    systemPrompt,
    userPrompt,
    trimmedCurrent,
    sourceBlocks, demonstration,
    recall, teaser,
    exercise: experiment?.[0] === "retrieval" ? recallQuestion(topic,chinese) : "",
    hasPageImages,
    requestImages,
    messages: [new SystemMessage(systemPrompt), humanMessage],
  };
}

/**
 * Stream-generate AI narration for a visible page so the first sentence can start speaking
 * within seconds while the remainder finishes streaming.
 */
export async function generateStorytellerNarrationStream(
  params: GenerateStorytellerNarrationParams,
): Promise<StorytellerNarrationResult> {
  try {
    return await streamStorytellerNarration(params, false);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== MALFORMED_NARRATION || params.signal?.aborted) throw error;
    return streamStorytellerNarration(params, true);
  }
}

async function streamStorytellerNarration(
  params: GenerateStorytellerNarrationParams,
  retry: boolean,
): Promise<StorytellerNarrationResult> {
  const {
    aiConfig,
    snapshot,
    memory,
    settings,
    signal,
    timeoutMs,
    onFirstSentence,
    onScriptStream,
  } = params;
  const startedAt = performance.now();
  const prepared = buildPreparedRequest(params, retry);
  const promptPreview: StorytellerPromptPreview = {
    systemPrompt: prepared.systemPrompt,
    userPrompt: prepared.userPrompt,
    imageCount: prepared.requestImages.length,
    imageBytesApprox: estimateImageBytes(prepared.requestImages),
    estimatedInputChars: prepared.systemPrompt.length + prepared.userPrompt.length,
    durationMs: 0,
    pageImages: prepared.requestImages.length ? prepared.requestImages : undefined,
    imageGroup: prepared.requestImages.length ? crypto.randomUUID() : undefined,
    fromCache: false,
  };
  params.onPrompt?.(promptPreview);
  let fullOutput = "", failure:string|undefined;
  const linked = createLinkedAbortController(signal, timeoutMs);

  try {
    const { endpoint, model } = resolveActiveEndpoint(aiConfig);
    const temperature = settings.persona === "custom" || settings.perspective === "third" ? 0.15 : 0.4;
    const outputLimit = detailLevel(settings.condensation)[4];
    const stream = endpoint.provider === "ollama" && !endpoint.useExactRequestUrl
      ? ollamaNarration(endpoint, model, prepared.systemPrompt, prepared.userPrompt,
          prepared.requestImages, temperature, linked.signal, outputLimit, params.priority, params.onDispatched)
      : await (await createChatModel(aiConfig, {
          temperature, deepThinking: false, maxTokens: outputLimit, streaming: true,
        })).stream(prepared.messages, { signal: linked.signal });

    let firstSentence = "";
    let firstSentenceMs: number | undefined;
    const omitMargins = (script: string) => stripNarrationMargins(script, snapshot.marginLines ?? [], prepared.trimmedCurrent);

    for await (const chunk of stream) {
      linked.bump();
      if (linked.signal.aborted) {
        if (linked.didTimeout()) {
          throw new Error(
            `大模型响应超时（超过 ${Math.round((timeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS) / 1000)} 秒），请检查本地模型是否负载过高或更换更轻量的模型。`,
          );
        }
        throw new DOMException("Aborted", "AbortError");
      }
      const piece = extractMessageText(chunk.content);
      if (!piece) continue;
      fullOutput += piece;

      const cleanVisible = visibleNarration(fullOutput);
      const sanitized = omitMargins(sanitizeSpokenScript(cleanVisible));
      if (sanitized) {
        onScriptStream?.(sanitized);
      }

      if (!firstSentence && sanitized && !/^[{`]/.test(cleanVisible.trim())) {
        const sentenceMatch = sanitized.match(/^[\s\S]*?(?:[。！？!?；;]|\.(?=\s|$)(?<!\d\.))/);
        if (sentenceMatch) {
          firstSentence = sentenceMatch[0].trim();
          firstSentenceMs = Math.round(performance.now() - startedAt);
          onFirstSentence?.(firstSentence, narrationCues(fullOutput, [firstSentence], prepared.sourceBlocks, snapshot.scanRegions, snapshot.scanText)[0]);
        }
      }
    }

    const durationMs = Math.round(performance.now() - startedAt);
    const parsed = parseStorytellerResponse(
      fullOutput,
      memory?.runningSummary ?? "",
      prepared.trimmedCurrent,
    );
    parsed.script = omitMargins(parsed.script);
    if (!parsed.script.trim()) throw new Error("Storyteller model returned only page headers or footers.");
    const closing = prepared.exercise && !/[？?]/.test(parsed.script)
      ? [prepared.exercise] : [];
    const speechSegments = firstSentence && parsed.script.startsWith(firstSentence)
      ? [firstSentence, ...splitStorytellerSpeech(parsed.script.slice(firstSentence.length))]
      : splitStorytellerSpeech(parsed.script);

    if (!firstSentence && speechSegments[0]) {
      firstSentenceMs = durationMs;
      onFirstSentence?.(speechSegments[0], narrationCues(fullOutput, speechSegments, prepared.sourceBlocks, snapshot.scanRegions, snapshot.scanText)[0]);
    }

    const sourceCues = narrationCues(fullOutput,speechSegments,prepared.sourceBlocks,snapshot.scanRegions,snapshot.scanText);
    const references = [...markedReference(fullOutput,speechSegments,"R",prepared.recall), ...markedReference(fullOutput,speechSegments,"T",prepared.teaser)];
    const sources = snapshot.scanRegions?.length ? snapshot.scanText ?? [] : prepared.sourceBlocks;
    const previous = memory?.recentNarrationTail ?? "";
    const reasons = pageReviewReasons(sources, parsed.script, previous);
    const comparison = prepared.demonstration;
    if (comparison && !/同一|相同|两台|分别|一样|并排|对照|对比|same input|side by side/i.test(parsed.script)) {
      reasons.push("核对演示证据，指出什么在相同条件下产生了不同结果。");
    }
    // A short, text-only editorial pass can run while the lead is spoken. No visual second pass.
    const detail = ["expanded", "guided", "detailed", "faithful", "narrative", "balanced"].includes(settings.condensation);
    if (detail && reasons.length && sources.length && speechSegments.length > 1 && /[\u3400-\u9fff]/.test(parsed.script)) {
      const started = Date.now();
      const system = "你是有声书事实编辑。先对照原书与初稿，核对列出的疑点。只改有具体依据的错误，按初稿人称用顺口的一句话改正；禁止写出原书没说的感受、因果和动作。已播的第1句保持。输出每条一行：稿件句号序号|来源序号|改后的一句。若遗漏重要的页末场景，可用末句序号加1。已正确就只答OK。";
      const numbered = (lines: string[]) => lines.map((line,i) => (i+1) + " " + line).join("\n");
      const input = "原书：\n" + numbered(sources) + "\n上页原文收尾：" + (snapshot.previousSourceTail ?? "") +
        "\n刚播过的上页讲稿：" + previous + "\n本页初稿：\n" + numbered(speechSegments) + "\n核对：" + reasons.join(" ");
      let output = "", error: string | undefined;
      try {
        const tokens = endpoint.provider === "ollama" && !endpoint.useExactRequestUrl
          ? ollamaNarration(endpoint, model, system, input, undefined, 0, linked.signal, 220, params.priority)
          : await (await createChatModel(aiConfig, { deepThinking:false, streaming:true, maxTokens:220, temperature:0 }))
              .stream([new SystemMessage(system), new HumanMessage(input)], {signal:linked.signal});
        for await (const token of tokens) {
          linked.bump();
          output += extractMessageText(token.content);
        }
        const protectedSentences = new Set([0, ...references.map(ref => ref.sentence)]);
        const edits = groundedEdits(output, sources, speechSegments, protectedSentences);
        for (const edit of edits) {
          speechSegments[edit.sentence] = edit.text;
          const rows = snapshot.scanRegions?.[edit.source];
          sourceCues[edit.sentence] = rows?.length ? { rows } : { text: sources[edit.source] };
        }
        if (edits.length) {
          parsed.script = speechSegments.join(" ");
          parsed.updatedSummary = extractNarrationTail(parsed.script);
        }
      } catch(e) {
        error = String(e);
        if (signal?.aborted) throw e;
      } finally {
        void logTurn({ at:started, book:params.bookTitle, page:snapshot.pageLabel, kind:"讲稿事实复核",
          model, system, input, output, error, ms:Date.now()-started });
      }
    }
    promptPreview.durationMs = Math.round(performance.now()-startedAt);
    promptPreview.firstSentenceMs = firstSentenceMs;

    return {
      pageKey: snapshot.pageKey,
      pageLabel: snapshot.pageLabel,
      script: [parsed.script,...closing].join(" "),
      speechSegments: [...(speechSegments.length > 0 ? speechSegments : [parsed.script]),...closing],
      references,
      sourceCues: [...sourceCues, ...closing.map(()=>null)],
      updatedSummary: parsed.updatedSummary,
      cliffhangerNote: prepared.teaser && parsed.cliffhangerNote && markedReference(fullOutput,speechSegments,"T",prepared.teaser).length ? parsed.cliffhangerNote + "（依据 P."+prepared.teaser.page+"）" : undefined,
      sourceTail: (prepared.trimmedCurrent || [...(snapshot.scanText ?? []), ...(snapshot.unassignedLines ?? [])].join(' ')).slice(-380),
      sourceExcerpt: (prepared.trimmedCurrent || snapshot.scanText?.join(" ") || "").slice(0, 220),
      promptPreview,
      fromCache: false,
    };
  } catch (err) {
    failure=String(err);
    if (linked.didTimeout()) {
      throw new Error(
        `大模型响应超时（超过 ${Math.round((timeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS) / 1000)} 秒），请检查本地模型是否运行正常或更换更轻量的模型。`,
      );
    }
    throw err;
  } finally {
    linked.cleanup();
    void logTurn({at:Date.now(),book:params.bookTitle,page:snapshot.pageLabel,kind:"说书",model:aiConfig.activeModel||"",system:prepared.systemPrompt,input:prepared.userPrompt,output:fullOutput,ms:Math.round(performance.now()-startedAt),error:failure,images:snapshot.pageImages,imageGroup:promptPreview.imageGroup});
  }
}

/**
 * Non-streaming generation (used for background prefetching or batch calls).
 */
export async function generateStorytellerNarration(
  params: GenerateStorytellerNarrationParams,
): Promise<StorytellerNarrationResult> {
  return generateStorytellerNarrationStream(params);
}
