import { StoryImages } from "./StoryImages";
import { SpeechVoicePicker } from "./SpeechVoicePicker";
import { toast } from "sonner";
import { usePlaybackHistory } from "@/lib/reader/playback-history";
import {PromptManagement} from "../settings/PromptManagement";
import {StoryGuide} from "./StoryGuide";
import {StoryCache} from "./StoryCache";
import { StorytellerRecallRail } from "./StorytellerRecallRail";
import { listeningExperiments } from "@app/core/storyteller";
import { KnowledgeNotes } from "./KnowledgeNotes";
import { DETAIL_LEVELS, narrationCacheKey } from "@app/core/storyteller";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  DEFAULT_SYSTEM_VOICE_VALUE,
  findSystemVoiceLabel,
  getSystemVoiceOptions,
  groupSystemVoiceOptions,
  resolveSystemVoiceValue,
} from "@/lib/tts/system-voices";
import {
  DASHSCOPE_VOICES,
  EDGE_TTS_VOICES,
  type TTSEngine,
  getSystemVoices,
} from "@/lib/tts/tts-service";
import { useTTSStore } from "@/stores/tts-store";
import { useStorytellerStore } from "@app/core/stores";
import type {
  StorytellerBookMemory,
  StorytellerForeshadowingMode,
  StorytellerImageQuality,
  StorytellerNarrationLanguage,
  StorytellerPageInputMode,
  StorytellerPersona,
  StorytellerPromptPreview,
  StorytellerSettings,
} from "@app/core/storyteller";
import {
  type TTSPlayState,
  getLocaleDisplayLabel,
  getTTSVoiceLabel,
  groupEdgeTTSVoices,
} from "@app/core/tts";
import { cn } from "@app/core/utils";
import {
  Copy, StepBack, StepForward,
  GripHorizontal,
  BookOpenText,
  Brain,
  ChevronDown,
  ChevronUp,
  FileText,
  Loader2,
  Minus,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

export type StorytellerPhase =
  | "idle"
  | "preparing"
  | "playing"
  | "paused"
  | "turning"
  | "completed";

export interface StorytellerOverlayProps {
  visible: boolean;
  bookId: string;
  chapterTitle?: string;
  phase: StorytellerPhase;
  currentPageKey: string;
  pageLabel: string;
  speechSegments: string[];
  isGeneratingScript: boolean;
  currentChunkIndex: number;
  cliffhangerNote?: string;
  promptPreview: StorytellerPromptPreview | null;
  currentPageImages: string[];
  isCurrentFromCache: boolean;
  isPrefetchingNext: boolean;
  prefetchedAheadCount: number;
  errorMessage?: string | null;
  ttsPlayState: TTSPlayState;
  onPlayPause: () => void | Promise<void>;
  onPrevPage: () => void | Promise<void>;
  onNextPage: () => void | Promise<void>;
  seekSentence: (index:number)=>void;
  onReplayPage: () => void | Promise<void>;
  onClearPageCache: () => void;
  onClearAllCache: () => void;
  onClearMemory: () => void;
  onClose: () => void;
}

export function StorytellerOverlay({
  visible,
  bookId,
  chapterTitle,
  phase,
  currentPageKey,
  pageLabel,
  speechSegments,
  isGeneratingScript,
  currentChunkIndex,
  cliffhangerNote,
  promptPreview,
  currentPageImages,
  isCurrentFromCache,
  isPrefetchingNext,
  prefetchedAheadCount,
  errorMessage,
  ttsPlayState,
  onPlayPause,
  onPrevPage,
  onNextPage,
  onReplayPage, seekSentence,
  onClearPageCache,
  onClearAllCache,
  onClearMemory,
  onClose,
}: StorytellerOverlayProps) {
  const { t, i18n } = useTranslation();
  const settings = useStorytellerStore((s) => s.settings);
  const updateSettings = useStorytellerStore((s) => s.updateSettings);
  const scope = narrationCacheKey(bookId, settings);
  const memory: StorytellerBookMemory | null = useStorytellerStore(
    (s) => s.memoriesByBook[scope] ?? null,
  );
  const cachedPageCount = useStorytellerStore(
    (s) => Object.keys(s.cachedPagesByBook[scope] ?? {}).length,
  );

  const activeSentence = useTTSStore((s) => s.activeSentence);
  const playbackEntries = usePlaybackHistory(state => state.entries);
  const playbackPhase = useTTSStore((s) => s.playbackPhase);
  const ttsConfig = useTTSStore((s) => s.config);
  const updateTTSConfig = useTTSStore((s) => s.updateConfig);

  const panelRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const subtitleScale = settings.subtitleScale ?? 1;
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const resize = (event: WheelEvent) => {
      if (!event.ctrlKey || !event.deltaY || !(event.target as Element)?.closest("[data-subtitle-card]")) return;
      event.preventDefault();
      event.stopPropagation();
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 300 : 1);
      const current = useStorytellerStore.getState().settings.subtitleScale ?? 1;
      updateSettings({subtitleScale: current * Math.exp(-Math.max(-160, Math.min(160, pixels)) * 0.0018)});
    };
    panel.addEventListener("wheel", resize, {passive: false});
    return () => panel.removeEventListener("wheel", resize);
  }, [visible, updateSettings]);
  type Position = { x: number; y: number };
  type SubtitleResize = { height: number; panelHeight: number; panelBottom: number; viewport: number; top: number };
  const resizeStart = useRef<(SubtitleResize & { clientY: number }) | null>(null);
  const [resizePreview, setResizePreview] = useState<{ subtitleHeight: number; panelPosition: Position } | null>(null);
  const drag = useRef<{ clientX: number; clientY: number; position: Position } | null>(null);
  const [dragPosition, setDragPosition] = useState<Position | null>(null);
  const position = resizePreview?.panelPosition ?? dragPosition ?? settings.panelPosition;
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  const subtitleHeight = resizePreview?.subtitleHeight ?? settings.subtitleHeight;
  const readSubtitleSize = (): SubtitleResize | undefined => {
    const panel = panelRef.current;
    const parent = panel?.parentElement;
    const transcript = transcriptRef.current;
    if (!panel || !parent || !transcript) return;
    const panelTop = panel.getBoundingClientRect().top - parent.getBoundingClientRect().top;
    return { height: transcript.offsetHeight, panelHeight: panel.offsetHeight,
      panelBottom: panelTop + panel.offsetHeight, viewport: parent.clientHeight, top: panelTop };
  };
  const resizeSubtitles = (start: SubtitleResize, delta: number) => {
    const maxHeight = Math.max(32, Math.min(start.height + start.top, window.innerHeight - 250));
    const height = Math.round(Math.min(maxHeight, Math.max(32, start.height + delta)));
    const panelHeight = start.panelHeight + height - start.height;
    return { subtitleHeight: height, panelPosition: {
      x: position.x, y: clamp((start.panelBottom - panelHeight) / Math.max(1, start.viewport - panelHeight)),
    } };
  };
  const move = (clientX: number, clientY: number) => {
    const panel = panelRef.current;
    const parent = panel?.parentElement;
    if (!panel || !parent || !drag.current) return position;
    const from = drag.current;
    return {
      x: clamp(from.position.x + (clientX - from.clientX) / Math.max(1, parent.clientWidth - panel.offsetWidth)),
      y: clamp(from.position.y + (clientY - from.clientY) / Math.max(1, parent.clientHeight - panel.offsetHeight)),
    };
  };
  const { i18n:subtitleLocale }=useTranslation();
  const zh=subtitleLocale.language.startsWith("zh");
  const [subtitlesExpanded, setSubtitlesExpanded] = useState(false);
  const [systemVoices, setSystemVoices] = useState<SpeechSynthesisVoice[]>([]);
  const activeSentenceRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const loadVoices = () => setSystemVoices(getSystemVoices());
    loadVoices();
    window.speechSynthesis?.addEventListener?.("voiceschanged", loadVoices);
    return () => window.speechSynthesis?.removeEventListener?.("voiceschanged", loadVoices);
  }, []);

  useEffect(() => {
    void currentChunkIndex;
    void speechSegments;
    if (activeSentenceRef.current) {
      activeSentenceRef.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [currentChunkIndex, speechSegments]);

  const displayLocale = i18n.resolvedLanguage || i18n.language;
  const edgeVoiceGroups = useMemo(() => groupEdgeTTSVoices(EDGE_TTS_VOICES), []);
  const systemVoiceOptions = useMemo(() => getSystemVoiceOptions(systemVoices), [systemVoices]);
  const systemVoiceGroups = useMemo(
    () => groupSystemVoiceOptions(systemVoiceOptions),
    [systemVoiceOptions],
  );
  const selectedSystemVoiceValue = useMemo(
    () => resolveSystemVoiceValue(ttsConfig.voiceName, systemVoiceOptions),
    [ttsConfig.voiceName, systemVoiceOptions],
  );
  const voiceLabel = getTTSVoiceLabel(ttsConfig);

  if (!visible) return null;

  const isBusy = phase === "preparing" || phase === "turning" || ttsPlayState === "loading";
  const isPlaying = phase === "playing" && ttsPlayState === "playing";
  const safeChunkIndex =
    speechSegments.length > 0
      ? Math.max(0, Math.min(currentChunkIndex, speechSegments.length - 1))
      : 0;

  const personaLabel =
    settings.persona === "bedtime"
      ? t("storyteller.personaBedtime")
      : settings.persona === "storyteller"
        ? t("storyteller.personaStoryteller")
        : settings.persona === "mentor"
          ? t("storyteller.personaMentor")
          : t("storyteller.personaCustom");

  const latestScript = speechSegments[speechSegments.length - 1];
  const miniSubtitle = settings.showSubtitles
    ? (isGeneratingScript && latestScript) ||
      ((phase === "playing" || phase === "paused") ? activeSentence : undefined) ||
      latestScript
    : undefined;
  const scriptStatus = isGeneratingScript && (zh ? "讲稿生成中…" : "Generating script…");

  const physical = pageLabel.match(/^(\d+)\s*\/\s*(\d+)$/);
  const statusText =
    phase === "preparing"
      ? t("storyteller.preparing")
      : phase === "turning"
        ? (i18n.language.startsWith("zh") ? "正在翻页…" : "Turning page…")
        : phase === "playing"
          ? t(isPlaying ? "storyteller.playing" : playbackPhase === "decoding" ? "storyteller.decodingAudio" : playbackPhase === "starting" ? "storyteller.startingAudio" : "storyteller.waitingAudio")
          : phase === "paused"
            ? t("storyteller.paused")
            : phase === "completed"
              ? t("storyteller.completed")
              : t("storyteller.idle");

  const adjustRate = (delta: number) => {
    const nextRate = Math.max(0.5, Math.min(2.0, Math.round((ttsConfig.rate + delta) * 10) / 10));
    updateTTSConfig({ rate: nextRate });
  };

  return (
    <TooltipProvider delayDuration={250}>
      <div className="pointer-events-none absolute inset-2 bottom-10 z-[45]" onKeyDown={event => {
        if ((event.key !== " " && event.code !== "Space") || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
        const target = event.target as HTMLElement;
        if (target.isContentEditable || target.closest("input,textarea,select,[contenteditable=true],[role=dialog],[data-radix-popper-content-wrapper]")) return;
        const button = target.closest("button");
        if (button && !button.hasAttribute("data-space-toggle")) return;
        event.preventDefault();
        event.stopPropagation();
        void onPlayPause();
      }}>
      <StorytellerRecallRail
        key={bookId}
        bookId={bookId}
        pageKey={currentPageKey}
        pageLabel={pageLabel}
        currentSummary={memory?.lastPageKey === currentPageKey ? memory.runningSummary : undefined}
        speechSegments={speechSegments}
        zh={zh}
      />
      <div ref={panelRef} tabIndex={0} data-story-panel="" onPointerDown={event => {
              if (event.button !== 0 || !event.isPrimary) return;
              const target = event.target as Element;
              if (!target.closest("[data-panel-grip]") && (target.closest("[data-subtitle-text],button,input,select,textarea,[role=dialog],[data-radix-popper-content-wrapper]") || !target.closest("[data-drag-surface]"))) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              drag.current = { clientX: event.clientX, clientY: event.clientY, position };
            }}
            onPointerMove={event => { if (drag.current) setDragPosition(move(event.clientX, event.clientY)); }}
            onPointerUp={event => {
              if (drag.current) updateSettings({ panelPosition: move(event.clientX, event.clientY) });
              drag.current = null;
              setDragPosition(null);
            }}
            onLostPointerCapture={() => { drag.current = null; setDragPosition(null); }}
 className={cn("absolute flex max-h-full max-w-full flex-col items-center gap-1.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-500",
        settings.panelCollapsed ? (miniSubtitle ? "w-[min(27rem,100%)]" : "w-max") : "w-[min(48rem,100%)]")}
        style={{ width: settings.panelCollapsed ? undefined : `min(100%, ${Math.max(18, 48 * subtitleScale)}rem)`, left: position.x * 100 + "%", top: position.y * 100 + "%",
          transform: "translate(" + (-position.x * 100) + "%," + (-position.y * 100) + "%)",
          opacity: settings.panelOpacity }}>
        <div data-drag-surface="" className={cn("touch-none pointer-events-auto border border-border/60 bg-background/95 px-2 py-0.5 text-xs shadow", miniSubtitle ? "w-full rounded-2xl" : "rounded-2xl")}>
          <div className="flex flex-wrap items-center justify-center gap-1">
          <button data-panel-grip="" data-space-toggle="" type="button" aria-label={t("storyteller.movePanel")} title={t("storyteller.movePanel")}
            className="touch-none cursor-grab rounded p-1 active:cursor-grabbing"
            onKeyDown={event => {
              const offset = { ArrowLeft: [-0.05,0], ArrowRight: [0.05,0], ArrowUp: [0,-0.05], ArrowDown: [0,0.05] }[event.key];
              if (offset) { event.preventDefault(); event.stopPropagation();
                updateSettings({ panelPosition: { x: clamp(position.x + offset[0]), y: clamp(position.y + offset[1]) } }); }
            }}><GripHorizontal size={16} /></button>
          <StoryGuide zh={zh}/>
          {settings.panelCollapsed && <><span className="whitespace-nowrap">{pageLabel} · {scriptStatus || statusText}</span><StoryCache book={bookId} hit={isCurrentFromCache} clearAll={onClearAllCache}/><Button size="icon" variant="ghost" className="h-7 w-7 shrink-0"
            aria-label={t(isBusy || isPlaying ? "tts.pauseShort" : "tts.playShort")} onClick={onPlayPause}>
            {isPlaying ? <Pause size={15}/> : <Play size={15}/>}</Button></>}
          <button className="rounded p-1" type="button" aria-expanded={!settings.panelCollapsed}
            title={t(settings.panelCollapsed ? "storyteller.expandPanel" : "storyteller.collapsePanel")}
            aria-label={t(settings.panelCollapsed ? "storyteller.expandPanel" : "storyteller.collapsePanel")}
            onClick={() => updateSettings({ panelCollapsed: !settings.panelCollapsed })}>
            {settings.panelCollapsed ? <ChevronDown size={15}/> : <ChevronUp size={15}/>}
          </button>
          </div>
          {settings.panelCollapsed && miniSubtitle && (
            <p data-subtitle-text="" data-mini-subtitle="" style={{userSelect:"text",touchAction:"auto"}} title={miniSubtitle}
              className="line-clamp-2 break-words px-2 pb-1.5 text-center text-[13px] leading-snug text-foreground">
              {miniSubtitle}
            </p>
          )}
        </div>
        {!settings.panelCollapsed && <>
        {/* Live Storyteller Subtitle / Teleprompter Card */}
        {settings.showSubtitles && (
          <div data-subtitle-card="" data-drag-surface="" className="pointer-events-auto relative w-full rounded-2xl border border-border/60 bg-background/92 px-4 py-2.5 shadow-lg backdrop-blur-md">
            {speechSegments.length > 0 && (
              <button
                type="button"
                data-subtitle-resize=""
                aria-label={zh ? "调整字幕高度" : "Resize subtitles"}
                title={zh ? "上下拖动调整字幕高度" : "Drag up or down to resize subtitles"}
                className="group absolute left-1/2 top-0 flex h-3 w-20 -translate-x-1/2 -translate-y-1/2 cursor-ns-resize touch-none items-center justify-center rounded focus-visible:outline focus-visible:outline-2"
                onPointerDown={event => {
                  if (event.button !== 0 || !event.isPrimary) return;
                  const size = readSubtitleSize();
                  if (!size) return;
                  event.preventDefault();
                  event.stopPropagation();
                  resizeStart.current = { ...size, clientY: event.clientY };
                  event.currentTarget.setPointerCapture(event.pointerId);
                }}
                onPointerMove={event => {
                  const start = resizeStart.current;
                  if (start) setResizePreview(resizeSubtitles(start, start.clientY - event.clientY));
                }}
                onPointerUp={event => {
                  const start = resizeStart.current;
                  if (start && start.clientY !== event.clientY) updateSettings(resizeSubtitles(start, start.clientY - event.clientY));
                  resizeStart.current = null;
                  setResizePreview(null);
                }}
                onLostPointerCapture={() => { resizeStart.current = null; setResizePreview(null); }}
                onKeyDown={event => {
                  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                  const size = readSubtitleSize();
                  if (!size) return;
                  event.preventDefault();
                  event.stopPropagation();
                  updateSettings(resizeSubtitles(size, event.key === "ArrowUp" ? 24 : -24));
                }}
              >
                <span className="h-1 w-9 rounded-full bg-muted-foreground/45 group-hover:bg-foreground/70" />
              </button>
            )}
            <div data-drag-surface="" className="touch-none cursor-grab mb-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px]">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-amber-500/12 px-2 py-0.5 font-medium text-amber-600 dark:text-amber-400">
                  <Sparkles className="h-3 w-3 shrink-0" />
                  {personaLabel}
                </span>
                {pageLabel && (
                  <span className="shrink-0 whitespace-nowrap rounded-full bg-muted px-2 py-0.5 font-medium text-muted-foreground tabular-nums">
                    {pageLabel}
                  </span>
                )}
                <StoryCache book={bookId} hit={isCurrentFromCache} clearAll={onClearAllCache}/>
                <span data-story-status={phase} data-audio-phase={playbackPhase} className="max-w-full whitespace-nowrap truncate text-muted-foreground">{statusText}</span>
                {scriptStatus && phase !== "preparing" && <span className="max-w-full whitespace-nowrap truncate text-muted-foreground">{scriptStatus}</span>}
                {chapterTitle && (
                  <span
                    className="hidden max-w-[14rem] truncate rounded-full bg-muted/60 px-2 py-0.5 text-[10px] text-muted-foreground md:inline-block"
                    title={chapterTitle}
                  >
                    {chapterTitle}
                  </span>
                )}
                {speechSegments.length > 0 && (
                  <span className="shrink-0 whitespace-nowrap rounded-full bg-muted/60 px-2 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                    {(() => {
                      const cur = Math.min(Math.max(currentChunkIndex, 0) + 1, speechSegments.length);
                      const pct = Math.round((cur / speechSegments.length) * 100);
                      return zh ? `第 ${cur}/${speechSegments.length} 句 · ${pct}%` : `${cur}/${speechSegments.length} · ${pct}%`;
                    })()}
                  </span>
                )}
                {cliffhangerNote && (
                  <span
                    className="hidden items-center gap-1 truncate rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary sm:inline-flex"
                    title={cliffhangerNote}
                  >
                    {t("storyteller.foreshadowBadge")}: {cliffhangerNote}
                  </span>
                )}
              </div>

              <div className="ml-auto flex shrink-0 items-center gap-1.5">
                {isPrefetchingNext && (
                  <span className="text-[10px] text-muted-foreground/70">
                    {t("storyteller.prefetching")}
                  </span>
                )}
                {!isPrefetchingNext && prefetchedAheadCount > 0 && (
                  <span className="text-[10px] text-emerald-600 dark:text-emerald-400">
                    {t("storyteller.nextPrefetched", { count: prefetchedAheadCount })}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    updateSettings({ subtitleHeight: undefined });
                    setSubtitlesExpanded((prev) => !prev);
                  }}
                  className="flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label="Toggle subtitle height"
                >
                  {subtitlesExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronUp className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>

            {errorMessage && (
              <p className="text-xs leading-relaxed text-destructive">{errorMessage}</p>
            )}
            {speechSegments.length > 0 ? (
              <div
                ref={transcriptRef}
                className={cn(
                  "overflow-y-auto pr-1 text-[13px] leading-relaxed",
                )}
                style={subtitleHeight === undefined
                  ? { maxHeight: "min(50vh, " + ((subtitlesExpanded ? 9 : 4) * subtitleScale) + "rem)" }
                  : { height: subtitleHeight, maxHeight: "max(32px, calc(100dvh - 250px))" }}
              >
                {speechSegments.map((sentence, idx) => {
                  const isActive = idx === safeChunkIndex && (isPlaying || phase === "paused");
                  const isPast = idx < safeChunkIndex && (isPlaying || phase === "paused");
                  return (
                    <span
                      data-subtitle-text="" style={{userSelect:"text",cursor:"text"}}
                      key={`${idx}-${sentence.slice(0, 16)}`}
                      ref={isActive ? activeSentenceRef : undefined}
                      className={cn(
                        "mr-1 inline transition-colors duration-200",
                        isActive
                          ? "rounded bg-amber-500/15 px-1 py-0.5 font-medium text-foreground"
                          : isPast
                            ? "text-muted-foreground/65"
                            : "text-foreground/85",
                      )}
                    >
                      {sentence}
                    </span>
                  );
                })}
              </div>
            ) : !errorMessage && (
              <p className="text-xs italic text-muted-foreground/80">
                {phase === "preparing" ? t("storyteller.preparing") : t("storyteller.waitingText")}
              </p>
            )}
          </div>
        )}

        {/* Main Floating Control Dock */}
        <div data-drag-surface="" className="touch-none cursor-grab pointer-events-auto flex w-full max-w-2xl flex-wrap items-center justify-center sm:justify-between gap-x-2 gap-y-1 rounded-2xl border border-border/70 bg-background/95 px-2.5 py-1.5 shadow-xl backdrop-blur-md">
          {/* Left: Storyteller badge + Memory & Cache popover + Prompt Inspector + Copy */}
          <div className="flex flex-wrap items-center justify-center gap-0.5">
            <div className={`shrink-0 items-center gap-1.5 px-1 ${zh ? "flex" : "hidden sm:flex"}`}>
              <BookOpenText className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              <span className="shrink-0 whitespace-nowrap text-xs font-semibold text-foreground">
                {t("storyteller.title")}
              </span>
            </div>

            {/* Memory & Cache Popover */}
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 rounded-full px-2 text-xs text-muted-foreground hover:text-foreground"
                  title={t("storyteller.memoryTitle")}
                >
                  <Brain className="h-3.5 w-3.5" />
                  <span className="tabular-nums">{memory?.pagesReadCount ?? 0}</span>
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" side="top" className="z-[80] w-80 p-3.5">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-xs font-semibold text-foreground">
                        {t("storyteller.memoryTitle")}
                      </h4>
                      <p className="text-[11px] text-muted-foreground">
                        {t("storyteller.memoryPagesCount", {
                          count: memory?.pagesReadCount ?? 0,
                        })}{" "}
                        · {cachedPageCount}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      {cachedPageCount > 0 && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 gap-1 px-2 text-[11px] text-muted-foreground hover:text-destructive"
                          onClick={onClearAllCache}
                        >
                          <Trash2 className="h-3 w-3" />
                          {t("storyteller.clearAllCache")}
                        </Button>
                      )}
                      {memory?.runningSummary && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 gap-1 px-2 text-[11px] text-destructive hover:bg-destructive/10 hover:text-destructive"
                          onClick={onClearMemory}
                        >
                          <Trash2 className="h-3 w-3" />
                          {t("storyteller.memoryReset")}
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="max-h-40 overflow-y-auto rounded-lg border border-border/50 bg-muted/40 p-2.5 text-xs leading-relaxed text-muted-foreground">
                    {memory?.runningSummary?.trim() || t("storyteller.memoryEmpty")}
                  </div>
                </div>
              </PopoverContent>
            </Popover>

            {/* Prompt Transparency Popover */}
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 rounded-full text-muted-foreground hover:text-foreground"
                  title={t("storyteller.promptInspect")}
                >
                  <FileText className="h-3.5 w-3.5" />
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                side="top"
                className="z-[80] max-h-[min(72vh,var(--radix-popover-content-available-height))] w-[min(460px,var(--radix-popover-content-available-width))] overflow-y-auto p-4"
              >
                <div className="space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-2.5">
                    <h4 className="text-xs font-semibold text-foreground">
                      {t("storyteller.promptTitle")}
                    </h4>
                    {promptPreview && (
                      <span className="rounded-full bg-muted/70 px-2 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                        {promptPreview.fromCache
                          ? t("storyteller.promptStatsCached", {
                              chars: promptPreview.estimatedInputChars,
                              totalMs: promptPreview.durationMs,
                            })
                          : t("storyteller.promptStats", {
                              chars: promptPreview.estimatedInputChars,
                              firstMs: promptPreview.firstSentenceMs ?? promptPreview.durationMs,
                              totalMs: promptPreview.durationMs,
                            })}
                      </span>
                    )}
                  </div>

                  <details className="group rounded-xl border border-border/60 bg-muted/20 text-xs">
                    <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 font-medium text-foreground hover:bg-muted/30">
                      <span>{zh ? "本书最近的播放记录" : "Recent playback for this book"}</span>
                      <span className="text-[10px] tabular-nums text-muted-foreground">
                        {playbackEntries.filter(entry => entry.book === bookId).length}
                      </span>
                    </summary>
                    <ol className="max-h-48 space-y-2 overflow-auto border-t border-border/50 px-3 py-2">
                      {playbackEntries.filter(entry => entry.book === bookId).length === 0 ? (
                        <li className="text-[11px] text-muted-foreground">{zh ? "暂无播放记录" : "No playback records yet"}</li>
                      ) : playbackEntries.filter(entry => entry.book === bookId).map(entry => {
                        const timings = [
                          [zh ? "取得书页" : "Page ready", entry.sourceMs],
                          [zh ? "本机请求排队" : "Client queue", entry.queuedMs],
                          [zh ? "讲稿首句" : "First sentence", entry.firstSentenceMs],
                          [zh ? "音频起播" : "Audio started", entry.firstAudioMs],
                          [zh ? "播完本页" : "Audio completed", entry.endedMs],
                        ] as const;
                        return <li key={entry.id} className="border-t border-border/40 pt-1.5 first:border-t-0 first:pt-0">
                          <div className="font-medium text-foreground">{new Date(entry.started).toLocaleTimeString()} · {entry.page || "…"} {entry.cacheHit && <span className="ml-1 rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10px] text-emerald-600 dark:text-emerald-400">{zh ? "缓存命中" : "Cached"}</span>}</div>
                          <div className="mt-0.5 text-[11px] text-muted-foreground">{timings.filter(([,ms]) => ms != null).map(([label,ms]) => label + " " + ms + " ms").join(" · ")}</div>
                          {entry.error && <div className="mt-0.5 text-[11px] text-destructive">{entry.sentence && (zh ? "第 " + entry.sentence + " 句 · " : "Sentence " + entry.sentence + " · ")}{entry.error}</div>}
                        </li>;
                      })}
                    </ol>
                  </details>

                  {!promptPreview ? (
                    <p className="rounded-xl border border-dashed border-border/60 bg-muted/15 px-3 py-2.5 text-xs text-muted-foreground">{t("storyteller.promptEmpty")}</p>
                  ) : (
                    <>
                      {promptPreview.imageCount > 0 && (
                        <div className="space-y-2 rounded-xl border border-border/60 bg-muted/20 p-2.5">
                          <div className="text-[11px] font-medium text-foreground">
                            {t("storyteller.promptImages", {
                              count: promptPreview.imageCount,
                              kb: Math.max(1, Math.round(promptPreview.imageBytesApprox / 1024)),
                            })}
                          </div>
                          <StoryImages group={promptPreview.imageGroup} inline={currentPageImages} count={promptPreview.imageCount} />
                        </div>
                      )}

                      <div className="overflow-hidden rounded-xl border border-border/60 bg-muted/20">
                        <div className="flex items-center justify-between border-b border-border/40 bg-muted/40 px-2.5 py-1.5">
                          <span className="text-[11px] font-medium text-foreground">
                            {t("storyteller.promptSystem")}
                          </span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-5 w-5 rounded text-muted-foreground hover:text-foreground"
                            title={zh ? "复制系统提示词" : "Copy system prompt"}
                            onClick={() => void navigator.clipboard?.writeText(promptPreview.systemPrompt)}
                          >
                            <Copy className="h-3 w-3" />
                          </Button>
                        </div>
                        <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap p-2.5 text-[11px] leading-relaxed text-foreground/90">
                          {promptPreview.systemPrompt}
                        </pre>
                      </div>

                      <div className="overflow-hidden rounded-xl border border-border/60 bg-muted/20">
                        <div className="flex items-center justify-between border-b border-border/40 bg-muted/40 px-2.5 py-1.5">
                          <span className="text-[11px] font-medium text-foreground">
                            {t("storyteller.promptUser")}
                          </span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-5 w-5 rounded text-muted-foreground hover:text-foreground"
                            title={zh ? "复制用户提示词" : "Copy user prompt"}
                            onClick={() => void navigator.clipboard?.writeText(promptPreview.userPrompt)}
                          >
                            <Copy className="h-3 w-3" />
                          </Button>
                        </div>
                        <pre className="max-h-44 overflow-y-auto whitespace-pre-wrap p-2.5 text-[11px] leading-relaxed text-foreground/90">
                          {promptPreview.userPrompt}
                        </pre>
                      </div>
                    </>
                  )}

                  <div className="border-t border-border/50 pt-3">
                    <PromptManagement />
                  </div>
                </div>
              </PopoverContent>
            </Popover>

            <Button variant="ghost" size="icon" className="h-7 w-7 rounded-full" title={zh?"复制本页字幕":"Copy page subtitles"} disabled={!speechSegments.length} onClick={async()=>{
              try {await navigator.clipboard.writeText(speechSegments.join("\n"));toast.success(zh?"已复制本页字幕":"Subtitles copied");}
              catch(error){toast.error(String(error));}
            }}><Copy size={14}/></Button>
          </div>

          {/* Center: Transport Controls */}
          <div className="flex flex-wrap items-center justify-center gap-0.5 sm:gap-1">
            {([[-1,zh?"上一句":"Previous sentence",StepBack],[1,zh?"下一句":"Next sentence",StepForward]] as const).map(([delta,label,Icon])=><Button
              key={delta} variant="ghost" size="icon" className="h-8 w-8 rounded-full" title={label} aria-label={label}
              disabled={!speechSegments.length || currentChunkIndex+delta<0 || currentChunkIndex+delta>=speechSegments.length}
              onClick={()=>seekSentence(currentChunkIndex+delta)}><Icon size={15}/></Button>)}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 rounded-full"
                  aria-label={t("storyteller.prevPage")}
                  disabled={Boolean(physical && Number(physical[1]) <= 1)}
                  onClick={() => void onPrevPage()}
                >
                  <SkipBack className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("storyteller.prevPage")}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 rounded-full"
                  aria-label={t("storyteller.replayPage")}
                  onClick={() => void onReplayPage()}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("storyteller.replayPage")}</TooltipContent>
            </Tooltip>

            <Button
              size="icon"
              className="mx-0.5 h-9 w-9 rounded-full bg-amber-600 text-white shadow-sm hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-600"
              aria-label={isBusy || isPlaying ? t("tts.pauseShort") : t("tts.playShort")}
              onClick={() => void onPlayPause()}
            >
              {isBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : isPlaying ? (
                <Pause className="h-4 w-4" />
              ) : (
                <Play className="ml-0.5 h-4 w-4" />
              )}
            </Button>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 rounded-full"
                  aria-label={t("storyteller.nextPage")}
                  disabled={Boolean(physical && Number(physical[1]) >= Number(physical[2]))}
                  onClick={() => void onNextPage()}
                >
                  <SkipForward className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("storyteller.nextPage")}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 rounded-full text-muted-foreground hover:text-amber-600"
                  aria-label={t("storyteller.clearPageCache")}
                  onClick={onClearPageCache}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("storyteller.clearPageCache")}</TooltipContent>
            </Tooltip>
            <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full"
              aria-label={t("storyteller.clearAllCache")} title={t("storyteller.clearAllCache")}
              onClick={onClearAllCache}><Trash2 size={15}/></Button>

          </div>

          {/* Right: Rate + Voice + Storyteller Settings + Close */}
          <div className="flex flex-wrap items-center justify-center gap-0.5">
            <div className="flex items-center gap-0.5">
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 rounded-full"
                onClick={() => adjustRate(-0.1)}
              >
                <Minus className="h-3 w-3" />
              </Button>
              <span className="w-8 text-center text-[11px] tabular-nums text-muted-foreground">
                {ttsConfig.rate.toFixed(1)}x
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 rounded-full"
                onClick={() => adjustRate(0.1)}
              >
                <Plus className="h-3 w-3" />
              </Button>
            </div>

            {/* Voice Picker Popover */}
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 max-w-[96px] gap-1 rounded-full px-2 text-xs text-muted-foreground hover:text-foreground"
                  title={t("storyteller.voiceSettings")}
                >
                  <Volume2 className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{voiceLabel}</span>
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                side="top"
                className="z-[80] max-h-96 w-72 overflow-y-auto p-2"
              >
                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {t("tts.selectEngine")}
                </div>
                <div className="mb-2 flex flex-wrap gap-1 px-1">
                  {(
                    ["system", "dashscope", "xiaomi", "openai-compatible", "edge"] as TTSEngine[]
                  ).map((eng) => (
                    <Button
                      key={eng}
                      variant={ttsConfig.engine === eng ? "default" : "secondary"}
                      size="sm"
                      className="h-6 px-2 text-[11px]"
                      onClick={() => updateTTSConfig({ engine: eng })}
                    >
                      {eng === "edge"
                        ? "Edge"
                        : eng === "dashscope"
                          ? "DashScope"
                          : eng === "xiaomi"
                            ? "Xiaomi"
                            : eng === "openai-compatible"
                              ? "OpenAI"
                              : t("tts.system")}
                    </Button>
                  ))}
                </div>

                <SpeechVoicePicker />
                {ttsConfig.engine === "edge" &&
                  edgeVoiceGroups.map(([lang, voices]) => (
                    <div key={lang}>
                      <div className="bg-muted/60 px-2 py-1 text-[10px] font-medium text-muted-foreground">
                        {getLocaleDisplayLabel(lang, displayLocale)}
                      </div>
                      {voices.map((v) => (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => updateTTSConfig({ edgeVoice: v.id })}
                          className={cn(
                            "flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs hover:bg-muted",
                            ttsConfig.edgeVoice === v.id && "font-semibold text-primary",
                          )}
                        >
                          <span>{v.name}</span>
                          {ttsConfig.edgeVoice === v.id && <span>✓</span>}
                        </button>
                      ))}
                    </div>
                  ))}

                {ttsConfig.engine === "dashscope" &&
                  DASHSCOPE_VOICES.map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => updateTTSConfig({ dashscopeVoice: v.id })}
                      className={cn(
                        "flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs hover:bg-muted",
                        ttsConfig.dashscopeVoice === v.id && "font-semibold text-primary",
                      )}
                    >
                      <span>{v.label}</span>
                      {ttsConfig.dashscopeVoice === v.id && <span>✓</span>}
                    </button>
                  ))}

                {ttsConfig.engine === "system" && (
                  <>
                    <button
                      type="button"
                      onClick={() => updateTTSConfig({ voiceName: "", systemVoiceLabel: "" })}
                      className={cn(
                        "flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs hover:bg-muted",
                        selectedSystemVoiceValue === DEFAULT_SYSTEM_VOICE_VALUE &&
                          "font-semibold text-primary",
                      )}
                    >
                      <span>{t("tts.defaultVoice")}</span>
                      {selectedSystemVoiceValue === DEFAULT_SYSTEM_VOICE_VALUE && <span>✓</span>}
                    </button>
                    {systemVoiceGroups.map(([lang, langVoices]) => (
                      <div key={lang}>
                        <div className="bg-muted/60 px-2 py-1 text-[10px] font-medium text-muted-foreground">
                          {getLocaleDisplayLabel(lang, displayLocale)}
                        </div>
                        {langVoices.map((v) => (
                          <button
                            key={v.id}
                            type="button"
                            onClick={() =>
                              updateTTSConfig({
                                voiceName: v.id,
                                systemVoiceLabel: findSystemVoiceLabel(v.id, systemVoiceOptions),
                              })
                            }
                            className={cn(
                              "flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs hover:bg-muted",
                              selectedSystemVoiceValue === v.id && "font-semibold text-primary",
                            )}
                          >
                            <span className="truncate">{v.label}</span>
                            {selectedSystemVoiceValue === v.id && <span>✓</span>}
                          </button>
                        ))}
                      </div>
                    ))}
                  </>
                )}
              </PopoverContent>
            </Popover>

            {/* Storyteller Special Features Settings Popover */}
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 rounded-full"
                  title={t("storyteller.settingsTitle")}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                side="top"
                className="z-[80] max-h-[75vh] w-88 overflow-y-auto p-4"
              >
                <StorytellerSettingsPanel settings={settings} onUpdate={updateSettings} />
              </PopoverContent>
            </Popover>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 rounded-full text-muted-foreground hover:text-foreground"
                  onClick={onClose}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("storyteller.exit")}</TooltipContent>
            </Tooltip>
          </div>
        </div>
        </>}
      </div>
      </div>
    </TooltipProvider>
  );
}

function StorytellerSettingsPanel({
  settings,
  onUpdate,
}: {
  settings: StorytellerSettings;
  onUpdate: (updates: Partial<StorytellerSettings>) => void;
}) {
  const { t, i18n } = useTranslation();

  const personaOptions: Array<{
    id: StorytellerPersona;
    label: string;
    desc?: string;
  }> = [
    {
      id: "bedtime",
      label: t("storyteller.personaBedtime"),
      desc: t("storyteller.personaBedtimeDesc"),
    },
    {
      id: "storyteller",
      label: t("storyteller.personaStoryteller"),
      desc: t("storyteller.personaStorytellerDesc"),
    },
    {
      id: "mentor",
      label: t("storyteller.personaMentor"),
      desc: t("storyteller.personaMentorDesc"),
    },
    {
      id: "custom",
      label: t("storyteller.personaCustom"),
    },
  ];

  const condensationOptions = DETAIL_LEVELS.map(([id, zh, en]) => ({
    id, label: i18n.language.startsWith("zh") ? zh : en,
  }));

  const foreshadowOptions: Array<{ id: StorytellerForeshadowingMode; label: string }> = [
    { id: "off", label: t("storyteller.foreshadowOff") },
    { id: "occasional", label: t("storyteller.foreshadowOccasional") },
    { id: "every-page", label: t("storyteller.foreshadowEveryPage") },
  ];

  const inputModeOptions: Array<{ id: StorytellerPageInputMode; label: string }> = [
    { id: "text", label: t("storyteller.inputModeText") },
    { id: "smart", label: t("storyteller.inputModeSmart") },
    { id: "image", label: t("storyteller.inputModeImage") },
  ];

  const qualityOptions: Array<{ id: StorytellerImageQuality; label: string }> = [
    { id: "low", label: t("storyteller.qualityLow") },
    { id: "medium", label: t("storyteller.qualityMedium") },
    { id: "high", label: t("storyteller.qualityHigh") },
  ];

  const languageOptions: Array<{ id: StorytellerNarrationLanguage; label: string }> = [
    { id: "auto", label: t("storyteller.langAuto") },
    { id: "zh", label: t("storyteller.langZh") },
    { id: "en", label: t("storyteller.langEn") },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-1.5 border-b border-border/50 pb-2">
        <Sparkles className="h-3.5 w-3.5 text-amber-500" />
        <h3 className="text-xs font-semibold text-foreground">{t("storyteller.settingsTitle")}</h3>
      </div>

      <fieldset className="space-y-1.5">
        <legend className="text-xs font-medium">{t("storyteller.perspective")}</legend>
        <div className="flex flex-wrap gap-2">{(["original", "first", "second", "third"] as const).map(value =>
          <Button key={value} size="sm" variant={settings.perspective === value ? "default" : "secondary"}
            aria-pressed={settings.perspective === value} onClick={() => onUpdate({ perspective: value })}>
            {t("storyteller." + value + "Perspective")}
          </Button>)}</div>
        <p className="text-[11px] text-muted-foreground">{t("storyteller.cachePolicy")}</p>
      </fieldset>
      <label className="flex items-center gap-2 text-xs">
        {t("storyteller.panelOpacity")}
        <input type="range" min={35} max={100} step={5} value={Math.round(settings.panelOpacity * 100)}
          aria-label={t("storyteller.panelOpacity")} onChange={e => onUpdate({ panelOpacity: Number(e.target.value) / 100 })} />
        <span>{Math.round(settings.panelOpacity * 100)}%</span>
      </label>
      <details className="rounded border p-2"><summary className="cursor-pointer font-medium">{i18n.language.startsWith("zh")?"听书体验":"Listening experience"}</summary>
        {([["recall","回顾前文","Recall earlier pages"],["teaser","后文悬念","Teaser frequency"]] as const).map(([key,zh,en])=>{
          const label=i18n.language.startsWith("zh")?zh:en;
          return <label key={key} className="my-2 flex items-center gap-2">{label}<input type="range" min={0} max={7} step={1} aria-label={label} value={settings.listening[key]}
            onChange={e=>onUpdate({listening:{...settings.listening,[key]:Number(e.target.value)},...(key==="teaser"?{foreshadowing:Number(e.target.value)?"occasional":"off"}:{})})}/><output>{settings.listening[key]} / 7</output></label>;
        })}
        <p className="text-xs">{i18n.language.startsWith("zh")?"0 为关闭。档位越高，遇到相关页时越常穿插。":"0 is off. Higher levels allow more related references."}</p>
        {listeningExperiments.map(([id,zh,en])=><label key={id} className="mt-1 flex items-center gap-2"><input type="checkbox" checked={settings.listening.experiments.includes(id)}
          onChange={e=>onUpdate({listening:{...settings.listening,experiments:e.target.checked?[...settings.listening.experiments,id]:settings.listening.experiments.filter(x=>x!==id)}})}/>{i18n.language.startsWith("zh")?zh:en}</label>)}
        <KnowledgeNotes />
      </details>
      {/* Persona */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-medium text-muted-foreground">
          {t("storyteller.persona")}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {personaOptions.map((opt) => {
            const active = settings.persona === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onUpdate({ persona: opt.id })}
                className={cn(
                  "rounded-lg border px-2.5 py-2 text-left transition-colors",
                  active
                    ? "border-amber-500/60 bg-amber-500/10 text-foreground"
                    : "border-border/60 bg-background hover:bg-muted/60",
                )}
              >
                <div className="text-xs font-medium">{opt.label}</div>
                {opt.desc && (
                  <div className="mt-0.5 text-[10px] text-muted-foreground">{opt.desc}</div>
                )}
              </button>
            );
          })}
        </div>
        {settings.persona === "custom" && (
          <Textarea
            value={settings.customPersonaPrompt}
            onChange={(e) => onUpdate({ customPersonaPrompt: e.target.value })}
            placeholder={t("storyteller.customPromptPlaceholder")}
            className="mt-1.5 min-h-[68px] text-xs"
          />
        )}
      </div>

      {/* Page Input Mode & Image Quality */}
      <div className="space-y-2 rounded-xl border border-border/60 bg-muted/30 p-2.5">
        <div className="text-[11px] font-medium text-foreground">
          {t("storyteller.pageInputMode")}
        </div>
        <div className="grid grid-cols-3 gap-1">
          {inputModeOptions.map((opt) => (
            <Button
              key={opt.id}
              variant={settings.pageInputMode === opt.id ? "default" : "secondary"}
              size="sm"
              className="h-7 px-1.5 text-[11px]"
              onClick={() => onUpdate({ pageInputMode: opt.id })}
            >
              {opt.label}
            </Button>
          ))}
        </div>

        <div className="space-y-1.5 pt-1">
            <div className="text-[11px] text-muted-foreground">{t("storyteller.imageQuality")}</div>
            <div className="grid grid-cols-3 gap-1">
              {qualityOptions.map((opt) => (
                <Button
                  key={opt.id}
                  variant={settings.imageQuality === opt.id ? "default" : "secondary"}
                  size="sm"
                  className="h-7 px-1.5 text-[11px]"
                  onClick={() => onUpdate({ imageQuality: opt.id })}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
        </div>
      </div>

      {/* Condensation */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-medium text-muted-foreground">
          {t("storyteller.condensation")}
        </div>
        <div className="grid grid-cols-3 gap-1">
          {condensationOptions.map((opt) => (
            <Button
              key={opt.id}
              variant={settings.condensation === opt.id ? "default" : "secondary"}
              size="sm"
              className="h-7 text-[11px]"
              onClick={() => onUpdate({ condensation: opt.id })}
            >
              {opt.label}
            </Button>
          ))}
        </div>
      </div>

      {/* Foreshadowing / Cliffhanger */}
      <div className="space-y-2 rounded-xl border border-amber-500/25 bg-amber-500/5 p-2.5">
        <div className="text-[11px] font-medium text-foreground">
          {t("storyteller.foreshadowing")}
        </div>
        <div className="grid grid-cols-3 gap-1">
          {foreshadowOptions.map((opt) => (
            <Button
              key={opt.id}
              variant={settings.foreshadowing === opt.id ? "default" : "secondary"}
              size="sm"
              className="h-7 px-1.5 text-[11px]"
              onClick={() => onUpdate({ foreshadowing: opt.id, listening:{...settings.listening,teaser:opt.id==="off"?0:opt.id==="every-page"?7:3} })}
            >
              {opt.label}
            </Button>
          ))}
        </div>
        {settings.foreshadowing !== "off" && (
          <div className="space-y-1 pt-1">
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>{t("storyteller.spoilerHorizon")}</span>
              <span className="font-medium text-foreground">
                {t("storyteller.spoilerHorizonValue", { count: settings.spoilerHorizonPages })}
              </span>
            </div>
            <Slider
              min={10}
              max={400}
              step={10}
              value={[settings.spoilerHorizonPages]}
              onValueChange={([val]) => {
                if (typeof val === "number") onUpdate({ spoilerHorizonPages: val });
              }}
            />
          </div>
        )}
      </div>

      {/* Narration Language */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-medium text-muted-foreground">
          {t("storyteller.narrationLang")}
        </div>
        <div className="grid grid-cols-3 gap-1">
          {languageOptions.map((opt) => (
            <Button
              key={opt.id}
              variant={settings.narrationLanguage === opt.id ? "default" : "secondary"}
              size="sm"
              className="h-7 text-[11px]"
              onClick={() => onUpdate({ narrationLanguage: opt.id })}
            >
              {opt.label}
            </Button>
          ))}
        </div>
      </div>

      {/* Switches & Sliders */}
      <div className="space-y-2.5 border-t border-border/50 pt-2.5">
        <label className="flex items-center justify-between text-xs text-foreground">
          {t("storyteller.highlightSource", "Highlight spoken passage")}
          <Switch checked={settings.highlightSource}
            aria-label={t("storyteller.highlightSource", "Highlight spoken passage")}
            onCheckedChange={(checked) => onUpdate({ highlightSource: checked })} />
        </label>
        <div className="flex items-center justify-between">
          <span className="text-xs text-foreground">{t("storyteller.doubleSpread")}</span>
          <Switch
            aria-label={t("storyteller.doubleSpread")}
            checked={settings.preferDoublePageSpread}
            onCheckedChange={(checked) => onUpdate({ preferDoublePageSpread: checked })}
          />
        </div>
        <div className="space-y-1">
          <label className="flex items-center justify-between gap-2 text-xs text-foreground">
            <span>{i18n.language.startsWith("zh") ? "跨页重叠上下文" : "Overlapping page context"}</span>
            <Switch
              aria-label={i18n.language.startsWith("zh") ? "跨页重叠上下文" : "Overlapping page context"}
              checked={settings.crossPageOverlap}
              onCheckedChange={(checked) => onUpdate({ crossPageOverlap: checked })}
            />
          </label>
          <p className="text-[10px] leading-relaxed text-muted-foreground">
            {i18n.language.startsWith("zh") ? "将当前页和下一页一起交给模型衔接；讲稿仍只讲当前页。" : "Send this page and the next page for context; narration still covers only this page."}
          </p>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-xs text-foreground">{t("storyteller.showSubtitles")}</span>
          <Switch
            aria-label={t("storyteller.showSubtitles")}
            checked={settings.showSubtitles}
            onCheckedChange={(checked) => onUpdate({ showSubtitles: checked })}
          />
        </div>
        <div className="flex items-center justify-between">
          <span className="text-xs text-foreground">{t("storyteller.prefetchNext")}</span>
          <Switch
            aria-label={t("storyteller.prefetchNext")}
            checked={settings.prefetchNextPage}
            onCheckedChange={(checked) => onUpdate({ prefetchNextPage: checked })}
          />
        </div>
        {settings.prefetchNextPage && (
          <div className="space-y-1 pt-0.5">
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>{t("storyteller.prefetchCount")}</span>
              <span className="tabular-nums text-foreground">
                {t("storyteller.prefetchCountValue", { count: settings.prefetchCount ?? 3 })}
              </span>
            </div>
            <Slider
              min={1}
              max={5}
              step={1}
              value={[settings.prefetchCount ?? 3]}
              onValueChange={([val]) => {
                if (typeof val === "number") onUpdate({ prefetchCount: val });
              }}
            />
          </div>
        )}
        <div className="space-y-1 pt-0.5">
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>{t("storyteller.pageTurnDelay")}</span>
            <span className="tabular-nums text-foreground">
              {(settings.pageTurnDelayMs / 1000).toFixed(2)}s
            </span>
          </div>
          <Slider
            min={0}
            max={2000}
            step={150}
            value={[settings.pageTurnDelayMs]}
            onValueChange={([val]) => {
              if (typeof val === "number") onUpdate({ pageTurnDelayMs: val });
            }}
          />
        </div>
      </div>
    </div>
  );
}
