import {logTurn} from "./history";
import { listeningDue, listeningExperiments, normalizeListening, recallQuestion, referenceAsides, relatedEvidence } from "./listening";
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

const MAX_CURRENT_TEXT_CHARS = 1800;
const MAX_UPCOMING_TEXT_CHARS = 450;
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
    .replace(/（(?:轻笑|停顿|叹气|压低声音|语气上扬|微笑)[^）]{0,16}）/g, "")
    .replace(/\((?:laughs?|pause|sighs?|whispers?|chuckles?)[^)]{0,20}\)/gi, "")
    .replace(/\n{2,}/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/**
 * Split narration script into smooth TTS sentence chunks for live subtitle sync.
 */
export function splitStorytellerSpeech(script: string): string[] {
  const normalized = sanitizeSpokenScript(script);
  if (!normalized) return [];

  const rawPieces = normalized
    .split(/(?<=[。！？!?；;…\n])/)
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
  const body = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").split("---SUMMARY---")[0];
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

export interface GenerateStorytellerNarrationParams {
  aiConfig: AIConfig;
  bookTitle: string;
  snapshot: StorytellerPageSnapshot;
  memory?: StorytellerBookMemory | null;
  settings: StorytellerSettings;
  signal?: AbortSignal;
  /** Maximum request duration in ms before aborting with a clear timeout error */
  timeoutMs?: number;
  /** Called as soon as the first spoken sentence is ready during streaming */
  onFirstSentence?: (firstSentence: string, cue?: StorySourceCue | null) => void;
  /** Called incrementally as the spoken script streams in */
  onPrompt?: (preview: StorytellerPromptPreview) => void;
  onScriptStream?: (partialScript: string) => void;
}

function buildPreparedRequest(params: GenerateStorytellerNarrationParams) {
  const { bookTitle, snapshot, memory, settings } = params;
  const trimmedCurrent = snapshot.currentText.trim().slice(0, MAX_CURRENT_TEXT_CHARS);
  const trimmedUpcoming = snapshot.upcomingText.trim().slice(0, MAX_UPCOMING_TEXT_CHARS);
  const hasPageImages = Boolean(snapshot.pageImages && snapshot.pageImages.length > 0);

  const sourceBlocks = trimmedCurrent.match(/[^。！？!?\n]+(?:[。！？!?]|$)|[^\n]+/g)
    ?.flatMap(block => block.trim().split(/(?<=\.)\s+(?=[A-Z])/)).filter(Boolean) ?? [];
  const numbered = sourceBlocks.map((block, i) => "[" + (i + 1) + "] " + block).join("\n");
  const listening=normalizeListening(settings.listening);
  const topic=trimmedCurrent || snapshot.scanText?.join(" ") || "";
  const futurePages=[...trimmedUpcoming.matchAll(/\[P\.(\d+)\]\s*([^\[]+)/g)].map(m=>({page:Number(m[1]),text:m[2]})).filter(p=>p.page>snapshot.sectionIndex+1);
  const recall=listeningDue(snapshot.sectionIndex,listening.recall,1) ? relatedEvidence(topic,(snapshot.previousPages ?? []).filter(p=>p.page>0 && p.page<=snapshot.sectionIndex)) : undefined;
  const teaser=!snapshot.isLastPage && settings.foreshadowing!=="off" && listeningDue(snapshot.sectionIndex,listening.teaser,4) ? relatedEvidence(topic,futurePages) : undefined;
  const enabled=listeningExperiments.filter(([id])=>listening.experiments.includes(id));
  const experiment=enabled[snapshot.sectionIndex % Math.max(1,enabled.length)];
  const { systemPrompt, userPrompt: basePrompt } = buildStorytellerPrompts({
    bookTitle,
    chapterTitle: snapshot.chapterTitle,
    pageLabel: snapshot.pageLabel,
    currentText: numbered,
    hasPageImages,
    upcomingText: "",
    runningSummary: memory?.runningSummary?.slice(0, MAX_SUMMARY_CHARS),
    recentNarrationTail: memory?.recentNarrationTail,
    isFirstPage: !memory || memory.pagesReadCount === 0,
    isLastPage: snapshot.isLastPage,
    settings,
  });

  const chinese = settings.narrationLanguage === "zh" || (settings.narrationLanguage === "auto" && /[\u3400-\u9fff]/.test(topic));
  const asides = referenceAsides(recall,teaser,chinese);
  const listeningPrompt = experiment?.[3] ?? "";
  const userPrompt = basePrompt + (listeningPrompt ? "\n"+listeningPrompt : "") + (snapshot.scanRegions?.length
    ? "\n图左蓝色编号对应原文段落。每句前标来源编号，如[3]。伏笔或无法定位标[0]。" +
      (snapshot.scanText?.some(Boolean) ? "\n段落索引：\n" + snapshot.scanText.map((text, i) =>
        text ? "[" + (i + 1) + "] " + text.slice(0, 64) : "").filter(Boolean).join("\n").slice(0, 1400) : "")
    : hasPageImages
    ? "\n每句前标注画面中对应段落的纵向百分比，如[y12-18]。过渡或伏笔标[0]。"
    : "\n每句前标来源编号，如[1]。过渡或伏笔标[0]。");
  const humanMessage = hasPageImages
    ? new HumanMessage({
        content: [
          { type: "text", text: userPrompt },
          ...(snapshot.pageImages ?? []).map((url) => ({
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
    sourceBlocks,
    asides,
    hasTeaser: Boolean(teaser),
    exercise: experiment?.[0] === "retrieval" ? recallQuestion(topic,chinese) : "",
    hasPageImages,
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
  const prepared = buildPreparedRequest(params);
  const promptPreview: StorytellerPromptPreview = {
    systemPrompt: prepared.systemPrompt,
    userPrompt: prepared.userPrompt,
    imageCount: snapshot.pageImages?.length ?? 0,
    imageBytesApprox: estimateImageBytes(snapshot.pageImages),
    estimatedInputChars: prepared.systemPrompt.length + prepared.userPrompt.length,
    durationMs: 0,
    pageImages: snapshot.pageImages,
    fromCache: false,
  };
  params.onPrompt?.(promptPreview);
  let fullOutput = "", failure:string|undefined;
  const linked = createLinkedAbortController(signal, timeoutMs);

  try {
    const { endpoint, model } = resolveActiveEndpoint(aiConfig);
    const temperature = settings.perspective === "third" ? 0.25 : settings.persona === "mentor" ? 0.55 : 0.75;
    const outputLimit = detailLevel(settings.condensation)[4];
    const stream = endpoint.provider === "ollama" && !endpoint.useExactRequestUrl
      ? ollamaNarration(endpoint, model, prepared.systemPrompt, prepared.userPrompt,
          snapshot.pageImages, temperature, linked.signal, outputLimit)
      : await (await createChatModel(aiConfig, {
          temperature, deepThinking: false, maxTokens: outputLimit, streaming: true,
        })).stream(prepared.messages, { signal: linked.signal });

    let firstSentence = "";
    let firstSentenceMs: number | undefined;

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

      const cleanVisible = fullOutput.split("---SUMMARY---")[0];
      const sanitized = sanitizeSpokenScript(cleanVisible);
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
    const closing = prepared.exercise && !/[？?]/.test(parsed.script)
      ? [prepared.exercise,...prepared.asides] : prepared.asides;
    const speechSegments = firstSentence && parsed.script.startsWith(firstSentence)
      ? [firstSentence, ...splitStorytellerSpeech(parsed.script.slice(firstSentence.length))]
      : splitStorytellerSpeech(parsed.script);

    if (!firstSentence && speechSegments[0]) {
      firstSentenceMs = durationMs;
      onFirstSentence?.(speechSegments[0], narrationCues(fullOutput, speechSegments, prepared.sourceBlocks, snapshot.scanRegions, snapshot.scanText)[0]);
    }

    promptPreview.durationMs = durationMs;
    promptPreview.firstSentenceMs = firstSentenceMs;

    return {
      pageKey: snapshot.pageKey,
      pageLabel: snapshot.pageLabel,
      script: [parsed.script,...closing].join(" "),
      speechSegments: [...(speechSegments.length > 0 ? speechSegments : [parsed.script]),...closing],
      sourceCues: [...narrationCues(fullOutput, speechSegments, prepared.sourceBlocks, snapshot.scanRegions, snapshot.scanText), ...closing.map(()=>null)],
      updatedSummary: parsed.updatedSummary,
      cliffhangerNote: prepared.hasTeaser ? prepared.asides[prepared.asides.length-1] : undefined,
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
    void logTurn({at:Date.now(),book:params.bookTitle,page:snapshot.pageLabel,kind:"说书",model:aiConfig.activeModel||"",system:prepared.systemPrompt,input:prepared.userPrompt,output:fullOutput,ms:Math.round(performance.now()-startedAt),error:failure,images:snapshot.pageImages});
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
