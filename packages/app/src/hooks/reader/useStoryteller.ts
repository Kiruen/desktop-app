import { usePlaybackHistory, type PlaybackObservation } from "@/lib/reader/playback-history";
import { useReadingReference } from "@/lib/reader/reference-card";
import {useAgent} from "@/lib/reader/agent";
import type { BookSelection, FoliateViewerHandle } from "@/components/reader/FoliateViewer";
import type { StorytellerPhase } from "@/components/reader/StorytellerOverlay";
import { useSettingsStore } from "@/stores/settings-store";
import { fetchOpenAITTSAudio } from "@app/core/tts";
import { useTTSStore } from "@/stores/tts-store";
import { useStorytellerStore } from "@app/core/stores";
import {
  type StorySourceCue,
  type StorytellerCachedPage,
  type StorytellerNarrationResult,
  type StorytellerPageSnapshot,
  type StorytellerPromptPreview,
  extractNarrationTail,
  narrationCacheKey,
  narrationCues,
  generateStorytellerNarrationStream,
  splitStorytellerSpeech,
} from "@app/core/storyteller";
import type { ReadSettings } from "@app/core/types";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

interface UseStorytellerOptions {
  bookId: string;
  bookTitle: string;
  foliateRef: React.RefObject<FoliateViewerHandle | null>;
  viewSettings: ReadSettings;
  updateReadSettings: (updates: Partial<ReadSettings>) => void;
  onWillStart?: () => void;
}

type NarrationSelection = Pick<BookSelection, "text" | "pdf">;

interface InFlightPrefetch {
  controller: AbortController;
  claimed: boolean;
  resultPromise: Promise<StorytellerNarrationResult>;
  promptPreview?: StorytellerPromptPreview;
  partialScript: string;
  firstSentence?: { text: string; cue?: StorySourceCue | null };
  onPrompt?: (preview: StorytellerPromptPreview) => void;
  onScriptStream?: (partial: string) => void;
  onFirstSentence?: (firstSentence: string, cue?: StorySourceCue | null) => void;
}

function findSelectedSentence(selection: NarrationSelection, cues: Array<StorySourceCue | null>, segments: string[]) {
  const box = selection.pdf?.boxes[0];
  const x = box ? (box[0] + box[2]) / 2 : undefined;
  const y = box ? (box[1] + box[3]) / 2 : undefined;
  const normalize = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const selected = normalize(selection.text);
  const matches = (text: string) => {
    const source = normalize(text);
    return !!source && !!selected && (source.includes(selected) || selected.includes(source));
  };
  const located = cues.findIndex(cue => {
    if (!cue) return false;
    if ("text" in cue) return matches(cue.text);
    if (y === undefined) return false;
    if ("rows" in cue) return cue.rows.some(row => x !== undefined &&
      x >= row.x - 0.005 && x <= row.x + row.w + 0.005 &&
      y >= row.y - 0.005 && y <= row.y + row.h + 0.005);
    return y * 100 >= cue.top && y * 100 <= cue.bottom;
  });
  return located >= 0 ? located : segments.findIndex(matches);
}

function withEarlierSources(cacheKey:string,snapshot:StorytellerPageSnapshot) {
  if(!snapshot.pageKey.startsWith("fixed:")) return snapshot;
  const earlier=new Map((snapshot.previousPages ?? []).map(p=>[p.page,p.text]));
  const cached=useStorytellerStore.getState().cachedPagesByBook[cacheKey] ?? {};
  const nearbyReferences: NonNullable<StorytellerPageSnapshot["nearbyReferences"]> = [];
  for(const entry of Object.values(cached)){
    const match=/^fixed:(\d+)$/.exec(entry.pageKey);
    if(!match) continue;
    const page=Number(match[1])+1;
    if (page !== snapshot.sectionIndex + 1 && Math.abs(page - snapshot.sectionIndex - 1) <= 30)
      for (const ref of entry.references ?? []) nearbyReferences.push({narratedPage:page,sourcePage:ref.page});
    if(entry.sourceExcerpt && page<=snapshot.sectionIndex && !earlier.has(page)) earlier.set(page,entry.sourceExcerpt);
  }
  return {...snapshot,previousSourceTail:cached['fixed:' + (snapshot.sectionIndex-1)]?.sourceTail ?? snapshot.previousSourceTail,nearbyReferences,previousPages:Array.from(earlier,([page,text])=>({page,text}))};
}

function narrativeTail(record: Pick<StorytellerCachedPage,"speechSegments"|"references"|"script">) {
  if (!record.references?.length) return extractNarrationTail(record.script);
  const references = new Set(record.references.map(ref => ref.sentence));
  return extractNarrationTail(record.speechSegments.filter((_,i) => !references.has(i)).join(" "));
}

function memoryBefore(bookId: string, index: number) {
  const store = useStorytellerStore.getState();
  const last = store.getBookMemory(bookId);
  if (!last) return null;
  if (last.lastPageKey === "fixed:" + (index - 1)) return last;
  for (let i = index - 1; i >= 0; i--) {
    const prior = store.getCachedPage(bookId, "fixed:" + i);
    if (prior) return { ...last, runningSummary: prior.updatedSummary,
      lastPageKey: prior.pageKey, recentNarrationTail: narrativeTail(prior) };
  }
  return null;
}

export function useStoryteller({
  bookId,
  bookTitle,
  foliateRef,
  viewSettings,
  updateReadSettings,
  onWillStart,
}: UseStorytellerOptions) {
  const { t } = useTranslation();

  const [isOpen, setIsOpen] = useState(false);
  const [phase, setPhase] = useState<StorytellerPhase>("idle");
  const [pageLabel, setPageLabel] = useState("");
  const [currentPageKey, setCurrentPageKey] = useState("");
  const [speechSegments, setSpeechSegments] = useState<string[]>([]);
  const [isGeneratingScript, setIsGeneratingScript] = useState(false);
  const [sourceCues, setSourceCues] = useState<Array<StorySourceCue | null>>([]);
  const [spokenOffset, setSpokenOffset] = useState(0);
  const [cliffhangerNote, setCliffhangerNote] = useState<string | undefined>(undefined);
  const [promptPreview, setPromptPreview] = useState<StorytellerPromptPreview | null>(null);
  const [currentPageImages, setCurrentPageImages] = useState<string[]>([]);
  const [isCurrentFromCache, setIsCurrentFromCache] = useState(false);
  const [isPrefetchingNext, setIsPrefetchingNext] = useState(false);
  const [prefetchedAheadCount, setPrefetchedAheadCount] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const settings = useStorytellerStore((s) => s.settings);
  const cacheKey = narrationCacheKey(bookId, settings);
  const saveBookMemory = useStorytellerStore((s) => s.saveBookMemory);
  const clearBookMemory = useStorytellerStore((s) => s.clearBookMemory);
  const getCachedPage = useStorytellerStore((s) => s.getCachedPage);
  const saveCachedPage = useStorytellerStore((s) => s.saveCachedPage);
  const clearNarrationCache = useStorytellerStore((s) => s.clearNarrationCache);

  const ttsPlayState = useTTSStore((s) => s.playState);
  const ttsCurrentChunkIndex = useTTSStore((s) => s.currentChunkIndex);
  const ttsLastError = useTTSStore((s) => s.lastError);
  const ttsPlay = useTTSStore((s) => s.play);
  const ttsPause = useTTSStore((s) => s.pause);
  const ttsResume = useTTSStore((s) => s.resume);
  const ttsStop = useTTSStore((s) => s.stop);
  const ttsSetOnEnd = useStorytellerTTSOnEnd();
  const ttsSetCurrentBook = useTTSStore((s) => s.setCurrentBook);

  const showReference=useAgent(s=>s.referenceCards);
  useEffect(()=>{
    if (!isOpen || phase!=="playing" || !showReference || ttsPlayState!=="playing") return;
    const record=getCachedPage(cacheKey,currentPageKey);
    const ref=record?.references?.find(r=>r.sentence===spokenOffset+ttsCurrentChunkIndex);
    const page=currentSnapshotRef.current?.sectionIndex;
    if(!ref || page==null) return;
    let active=true;
    const card={book:bookId,page:page+1,sourcePage:ref.page,heading:(ref.kind==="recall"?"前文回顾":"后文线索")+" · 第 "+ref.page+" 页",excerpt:ref.text};
    useReadingReference.getState().show(card);
    void foliateRef.current?.referenceImage(ref.page-1,ref.text).then(image=>{
      if(active && image && useReadingReference.getState().card?.excerpt===ref.text) useReadingReference.getState().show({...card,image});
    }).catch(()=>{});
    return ()=>{active=false;useReadingReference.getState().dismiss();};
  },[isOpen,phase,showReference,ttsPlayState,cacheKey,currentPageKey,spokenOffset,ttsCurrentChunkIndex,bookId,getCachedPage,foliateRef]);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const pausedLocation = useRef<{ index?: number; cfi?: string } | null>(null);
  const resuming = useRef(false);

  const sessionGenRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);
  const prefetchAbortRef = useRef<AbortController | null>(null);
  const currentSnapshotRef = useRef<StorytellerPageSnapshot | null>(null);
  const sourceHighlightZoomRef = useRef(viewSettings.fixedLayoutZoom ?? 1);
  const inFlightPrefetchRef = useRef<Map<string, InFlightPrefetch>>(new Map());
  const pendingRelocateResolverRef = useRef<(() => void) | null>(null);
  const pendingRelocateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const turnDelayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previousPaginatedLayoutRef = useRef<ReadSettings["paginatedLayout"] | null>(null);
  const ownsTTSRef = useRef(false);
  const traceRef = useRef({id: "", started: 0, heard: false});
  const beginTrace = useCallback(() => {
    traceRef.current = {id: usePlaybackHistory.getState().start(bookId), started: performance.now(), heard: false};
  }, [bookId]);
  const observe = useCallback((changes: Partial<PlaybackObservation>) => {
    if (traceRef.current.id) usePlaybackHistory.getState().record(traceRef.current.id, changes);
  }, []);
  useEffect(() => useTTSStore.subscribe((state, previous) => {
    if (!ownsTTSRef.current || !isOpenRef.current || state.currentBookId !== bookId) return;
    if (state.playState === "playing" && !traceRef.current.heard) {
      traceRef.current.heard = true;
      observe({firstAudioMs: Math.round(performance.now() - traceRef.current.started)});
    }
    if (state.playbackPhase === "error" && previous.playbackPhase !== "error") {
      observe({error: state.lastError ?? undefined, sentence: state.currentChunkIndex + 1 + spokenOffset});
    }
  }), [bookId, observe, spokenOffset]);

  useEffect(() => {
    const viewer = foliateRef.current;
    const snapshot = currentSnapshotRef.current;
    const cue = isOpen && settings.highlightSource && (phase === "playing" || phase === "paused")
      ? sourceCues[spokenOffset + ttsCurrentChunkIndex] : null;
    const zoom = viewSettings.fixedLayoutZoom ?? 1;
    const zoomChanged = sourceHighlightZoomRef.current !== zoom;
    sourceHighlightZoomRef.current = zoom;
    if (zoomChanged) {
      const frame = requestAnimationFrame(() => viewer?.highlightStorySource(snapshot?.sectionIndex ?? -1, cue));
      return () => {
        cancelAnimationFrame(frame);
        viewer?.highlightStorySource(-1, null);
      };
    }
    viewer?.highlightStorySource(snapshot?.sectionIndex ?? -1, cue);
    return () => viewer?.highlightStorySource(-1, null);
  }, [isOpen, settings.highlightSource, phase, sourceCues, spokenOffset, ttsCurrentChunkIndex, foliateRef, currentPageKey, viewSettings.fixedLayoutZoom]);

  const abortUnclaimedPrefetches = useCallback((preservePageKey?: string) => {
    const preserved = preservePageKey ? inFlightPrefetchRef.current.get(preservePageKey) : undefined;
    if (preserved) preserved.claimed = true;
    prefetchAbortRef.current?.abort();
    prefetchAbortRef.current = null;
    for (const [key, item] of inFlightPrefetchRef.current.entries()) {
      if (key !== preservePageKey) item.controller.abort();
    }
    inFlightPrefetchRef.current.clear();
    if (preservePageKey && preserved) {
      inFlightPrefetchRef.current.set(preservePageKey, preserved);
    }
  }, []);

  const cancelTimersAndRequests = useCallback((preservePageKey?: string) => {
    if (turnDelayTimerRef.current) {
      clearTimeout(turnDelayTimerRef.current);
      turnDelayTimerRef.current = null;
    }
    if (pendingRelocateTimerRef.current) {
      clearTimeout(pendingRelocateTimerRef.current);
      pendingRelocateTimerRef.current = null;
    }
    if (pendingRelocateResolverRef.current) {
      pendingRelocateResolverRef.current();
      pendingRelocateResolverRef.current = null;
    }
    activeAbortRef.current?.abort();
    activeAbortRef.current = null;
    abortUnclaimedPrefetches(preservePageKey);
    setIsPrefetchingNext(false);
    setIsGeneratingScript(false);
  }, [abortUnclaimedPrefetches]);

  useEffect(() => useStorytellerStore.subscribe((next, previous) => {
    if (next.settings === previous.settings) return;
    const changed = narrationCacheKey(bookId, next.settings) !== narrationCacheKey(bookId, previous.settings);
    if (changed || next.settings.prefetchNextPage !== previous.settings.prefetchNextPage ||
        next.settings.prefetchCount !== previous.settings.prefetchCount) {
      abortUnclaimedPrefetches();
      setPrefetchedAheadCount(0);
    }
  }), [abortUnclaimedPrefetches, bookId]);

  const waitForRelocateAndSettle = useCallback(async () => {
    await new Promise<void>((resolve) => {
      if (pendingRelocateTimerRef.current) {
        clearTimeout(pendingRelocateTimerRef.current);
      }
      pendingRelocateResolverRef.current = () => {
        pendingRelocateResolverRef.current = null;
        if (pendingRelocateTimerRef.current) {
          clearTimeout(pendingRelocateTimerRef.current);
          pendingRelocateTimerRef.current = null;
        }
        resolve();
      };
      pendingRelocateTimerRef.current = setTimeout(() => {
        pendingRelocateTimerRef.current = null;
        if (pendingRelocateResolverRef.current) {
          pendingRelocateResolverRef.current = null;
          resolve();
        }
      }, 1200);
    });

  }, []);

  const restartVisible = useRef<(index?: number) => Promise<void> | void>(() => {});
  const manualTarget = useRef<number | null>(null);
  const observedIndex = useRef<number | undefined>(undefined);
  const notifyRelocate = useCallback((index?: number) => {
    const changed = index !== undefined && observedIndex.current !== index;
    observedIndex.current = index;
    if (pendingRelocateResolverRef.current) {
      pendingRelocateResolverRef.current();
    } else if (changed && manualTarget.current === null && isOpenRef.current && phaseRef.current !== "paused") {
      restartVisible.current(index);
    }
  }, []);

  const toCachedPage = useCallback(
    (result: StorytellerNarrationResult): StorytellerCachedPage => ({
      pageKey: result.pageKey,
      pageLabel: result.pageLabel,
      script: result.script,
      speechSegments: result.speechSegments,
      sourceCues: result.sourceCues, references:result.references,
      updatedSummary: result.updatedSummary,
      cliffhangerNote: result.cliffhangerNote,
      sourceExcerpt: result.sourceExcerpt,
      sourceTail: result.sourceTail,
      promptPreview: result.promptPreview,
      cachedAt: Date.now(),
    }),
    [],
  );

  const readPlaybackPage = useCallback(async (
    viewer: FoliateViewerHandle,
    options: { sectionIndex?: number; forceRegenerate?: boolean } = {},
  ) => {
    const fixed = viewer.getFixedPage();
    if (fixed && !options.forceRegenerate) {
      const index = options.sectionIndex ?? fixed.index;
      const cached = getCachedPage(cacheKey, "fixed:" + index);
      if (cached) {
        const snapshot: StorytellerPageSnapshot = {
          pageKey: cached.pageKey, pageLabel: cached.pageLabel, sectionIndex: index,
          totalSections: fixed.count, isLastPage: index === fixed.count - 1,
          chapterTitle: "", currentText: "", upcomingText: "",
        };
        return { snapshot, cached };
      }
    }
    const settings = useStorytellerStore.getState().settings;
    const controller = new AbortController();
    activeAbortRef.current?.abort();
    activeAbortRef.current = controller;
    const timeoutSignal = AbortSignal.timeout(20_000);
    const requestSignal = AbortSignal.any([controller.signal, timeoutSignal]);
    const snapshot = await new Promise<Awaited<ReturnType<FoliateViewerHandle["getStorytellerPageSnapshot"]>>>(
      (resolve, reject) => {
        const onAbort = () => {
          if (timeoutSignal.aborted && !controller.signal.aborted) {
            reject(new Error("读取书页超时，请重试或翻到下一页"));
            return;
          }
          reject(
            controller.signal.reason instanceof Error
              ? controller.signal.reason
              : new DOMException("Aborted", "AbortError"),
          );
        };
        if (requestSignal.aborted) {
          onAbort();
          return;
        }
        requestSignal.addEventListener("abort", onAbort, { once: true });
        viewer
          .getStorytellerPageSnapshot({
            sectionIndex: options.sectionIndex,
            recallPages: settings.listening.recall ? 3 : 0,
            lookaheadPages:
              settings.listening.teaser && settings.foreshadowing !== "off"
                ? settings.spoilerHorizonPages
                : 0,
            crossPageOverlap: settings.crossPageOverlap,
            pageInputMode: settings.pageInputMode,
            imageQuality: settings.imageQuality,
            signal: requestSignal,
          })
          .then(
            (res) => {
              requestSignal.removeEventListener("abort", onAbort);
              resolve(res);
            },
            (err) => {
              requestSignal.removeEventListener("abort", onAbort);
              reject(err);
            },
          );
      },
    );
    return { snapshot, cached: null };
  }, [cacheKey, getCachedPage]);

  const startPrefetchAhead = useCallback(
    async (
      currentSnapshot: StorytellerPageSnapshot,
      seedSummary: string,
      seedTail: string,
      gen: number,
    ) => {
      const currentSettings = useStorytellerStore.getState().settings;
      if (narrationCacheKey(bookId, currentSettings) !== cacheKey || !currentSettings.prefetchNextPage) {
        setPrefetchedAheadCount(0);
        return;
      }

      prefetchAbortRef.current?.abort();
      const controller = new AbortController();
      prefetchAbortRef.current = controller;
      setIsPrefetchingNext(true);

      const count = Math.max(1, Math.min(5, currentSettings.prefetchCount || 3));
      let rollingSummary = seedSummary;
      let rollingTail = seedTail;
      let readyCount = 0;

      try {
        const offsets = Array.from({ length: count }, (_, i) => i + 1);
        const warmFirstSentence = async (script: string) => {
          const config = useTTSStore.getState().config;
          const first = splitStorytellerSpeech(script)[0];
          if (first && config.engine === "openai-compatible" && config.openaiTtsEndpoint === "audio-speech") {
            await fetchOpenAITTSAudio(first, config, controller.signal).catch(() => {});
          }
        };
        for (const offset of offsets) {
          const sectionIndex = currentSnapshot.sectionIndex + offset;
          if (sectionIndex < 0 || sectionIndex >= currentSnapshot.totalSections) continue;
          if (controller.signal.aborted || gen !== sessionGenRef.current || !isOpenRef.current) {
            break;
          }

          if(!useAgent.getState().images && currentSettings.pageInputMode==="image") break;
          const fixed = currentSnapshot.pageKey.startsWith("fixed:");
          const alreadyReady = fixed && useStorytellerStore.getState().getCachedPage(cacheKey, "fixed:" + sectionIndex);
          if (alreadyReady) {
            setPrefetchedAheadCount(++readyCount);
            rollingSummary = alreadyReady.updatedSummary;
            rollingTail = narrativeTail(alreadyReady);
            if (offset > 0) await warmFirstSentence(alreadyReady.script);
            continue;
          }
          const aheadSnapshot = await foliateRef.current?.getStorytellerPageSnapshot({
            signal: controller.signal,
            recallPages: currentSettings.listening.recall ? 3 : 0,
            lookaheadPages: !currentSettings.listening.teaser || currentSettings.foreshadowing === "off" ? 0 : currentSettings.spoilerHorizonPages,
            crossPageOverlap: currentSettings.crossPageOverlap,
            spreadOffset: offset,
            sectionIndex: currentSnapshot.pageKey.startsWith("fixed:") ? sectionIndex : undefined,
            pageInputMode: currentSettings.pageInputMode,
            imageQuality: currentSettings.imageQuality,
          });

          if (!aheadSnapshot || controller.signal.aborted || gen !== sessionGenRef.current) {
            break;
          }

          if ((aheadSnapshot.pageImages?.length || aheadSnapshot.adjacentPageImages?.length) && !useAgent.getState().images) continue;

          const existing = useStorytellerStore
            .getState()
            .getCachedPage(cacheKey, aheadSnapshot.pageKey);
          if (existing) {
            if (offset > 0) await warmFirstSentence(existing.script);
            readyCount += 1;
            setPrefetchedAheadCount(readyCount);
            rollingSummary = existing.updatedSummary;
            rollingTail = narrativeTail(existing);

            continue;
          }

          const currentMemory = useStorytellerStore.getState().getBookMemory(cacheKey);
          const anticipatedMemory = {
            bookId,
            runningSummary: rollingSummary,
            recentNarrationTail: rollingTail,
            lastPageKey: aheadSnapshot.pageKey,
            pagesReadCount: (currentMemory?.pagesReadCount ?? 0) + offset,
            updatedAt: Date.now(),
          };

          const aiConfig = useSettingsStore.getState().aiConfig;
          const itemController = new AbortController();
          const entry: InFlightPrefetch = {
            controller: itemController,
            claimed: false,
            partialScript: "",
            resultPromise: Promise.resolve(null as unknown as StorytellerNarrationResult),
          };
          const onLoopAbort = () => {
            if (!entry.claimed) itemController.abort(controller.signal.reason);
          };
          controller.signal.addEventListener("abort", onLoopAbort, { once: true });

          entry.resultPromise = generateStorytellerNarrationStream({
            priority: "background",
            aiConfig,
            bookTitle,
            snapshot: withEarlierSources(cacheKey,aheadSnapshot),
            memory: offset > 0 ? anticipatedMemory : memoryBefore(cacheKey, sectionIndex),
            settings: currentSettings,
            signal: itemController.signal,
            onPrompt: (preview) => {
              entry.promptPreview = preview;
              entry.onPrompt?.(preview);
            },
            onScriptStream: (partial) => {
              entry.partialScript = partial;
              entry.onScriptStream?.(partial);
            },
            onFirstSentence: (firstSentence, cue) => {
              if (!entry.firstSentence) entry.firstSentence = { text: firstSentence, cue };
              entry.onFirstSentence?.(firstSentence, cue);
            },
          }).finally(() => {
            controller.signal.removeEventListener("abort", onLoopAbort);
          });

          inFlightPrefetchRef.current.set(aheadSnapshot.pageKey, entry);
          const generated = await entry.resultPromise
            .then((res) => {
              const cached = toCachedPage(res);
              if (!itemController.signal.aborted && !entry.claimed && gen === sessionGenRef.current) {
                saveCachedPage(cacheKey, cached);
              }
              return cached;
            })
            .catch(() => null);
          if (inFlightPrefetchRef.current.get(aheadSnapshot.pageKey) === entry && !entry.claimed) {
            inFlightPrefetchRef.current.delete(aheadSnapshot.pageKey);
          }

          if (!generated || controller.signal.aborted || gen !== sessionGenRef.current) {
            break;
          }

          readyCount += 1;
          setPrefetchedAheadCount(readyCount);
          if (offset > 0) await warmFirstSentence(generated.script);
          rollingSummary = generated.updatedSummary;
          rollingTail = narrativeTail(generated);

        }
      } catch (error) {
        if (!controller.signal.aborted) console.warn("Storyteller prefetch failed", error);
      } finally {
        if (prefetchAbortRef.current === controller) {
          prefetchAbortRef.current = null;
        }
        if (gen === sessionGenRef.current) {
          setIsPrefetchingNext(false);
        }
      }
    },
    [bookId, cacheKey, bookTitle, foliateRef, saveCachedPage, toCachedPage],
  );

  const advanceToNextPage = useCallback(
    (gen: number, prevSnapshot: StorytellerPageSnapshot | null) => {
      if (!isOpenRef.current || gen !== sessionGenRef.current || phaseRef.current === "paused") return;

      observe({endedMs: Math.round(performance.now() - traceRef.current.started)});
      if (prevSnapshot?.isLastPage) {
        ownsTTSRef.current = false;
        ttsSetOnEnd(null);
        setPhase("completed");
        toast.success(t("storyteller.completed"));
        return;
      }

      const delayMs = useStorytellerStore.getState().settings.pageTurnDelayMs;
      setPhase("turning");

      turnDelayTimerRef.current = setTimeout(() => {
        turnDelayTimerRef.current = null;
        if (gen !== sessionGenRef.current || !isOpenRef.current) return;

        void (async () => {
          const viewer = foliateRef.current;
          if (!viewer) throw new Error(t("storyteller.pageNotReady"));
          const moved = waitForRelocateAndSettle();
          if (prevSnapshot?.pageKey.startsWith("fixed:")) {
            await viewer.goToIndex(prevSnapshot.sectionIndex + 1);
          } else {
            viewer.goNext();
          }
          await moved;
          if (gen !== sessionGenRef.current || !isOpenRef.current) return;

          beginTrace();
          const { snapshot: nextSnapshot, cached } = await readPlaybackPage(viewer);
          if (gen !== sessionGenRef.current || !isOpenRef.current) return;

          if (!nextSnapshot || nextSnapshot.pageKey === prevSnapshot?.pageKey) {
            throw new Error(t("storyteller.pageNotReady"));
          }

          await narrateSnapshotRef.current(nextSnapshot, gen, { cached });
        })().catch((error) => {
          if (gen !== sessionGenRef.current) return;
          setErrorMessage(error instanceof Error ? error.message : String(error));
          setPhase("idle");
        });
      }, delayMs);
    },
    [beginTrace, foliateRef, observe, readPlaybackPage, t, ttsSetOnEnd, waitForRelocateAndSettle],
  );

  const narrateSnapshot = useCallback(
    async (
      snapshot: StorytellerPageSnapshot,
      gen: number,
      options?: { forceRegenerate?: boolean; cached?: StorytellerCachedPage | null; selection?: NarrationSelection },
    ) => {
      if (gen !== sessionGenRef.current || !isOpenRef.current) return;

      observe({page: snapshot.pageLabel, sourceMs: Math.round(performance.now() - traceRef.current.started)});
      currentSnapshotRef.current = snapshot;
      setCurrentPageKey(snapshot.pageKey);
      setSourceCues([]);
      setPageLabel(snapshot.pageLabel);
      setCurrentPageImages(snapshot.pageImages ?? []);
      setErrorMessage(null);
      setSpokenOffset(0);

      const playFrom = (segments: string[], cues: Array<StorySourceCue | null>) => {
        setSourceCues(cues);
        const index = options?.selection ? findSelectedSentence(options.selection, cues, segments) : 0;
        if (index < 0) {
          setErrorMessage(t("reader.storySelectionNotFound", "Couldn't match the selection to the narration. Choose a sentence in the script to play it."));
          setPhase("idle");
          return;
        }
        setSpokenOffset(index);
        setPhase("playing");
        ownsTTSRef.current = true;
        ttsSetCurrentBook(bookTitle, snapshot.chapterTitle || snapshot.pageLabel, bookId);
        ttsSetOnEnd(() => advanceToNextPage(gen, snapshot));
        ttsPlay(segments.slice(index));
      };

      // 1. Check persistent cache first (unless explicitly cleared/forced)
      let cached: StorytellerCachedPage | null = null;
      let claimedInFlight: InFlightPrefetch | undefined;
      if (!options?.forceRegenerate) {
        cached = options?.cached ?? getCachedPage(cacheKey, snapshot.pageKey);
        if (!cached) {
          claimedInFlight = inFlightPrefetchRef.current.get(snapshot.pageKey);
          if (claimedInFlight) {
            claimedInFlight.claimed = true;
            inFlightPrefetchRef.current.delete(snapshot.pageKey);
          }
        }
      }

      if (gen !== sessionGenRef.current || !isOpenRef.current) return;

      if (!cached) {
        // A jump may land outside the prefetch window. Give this page the model immediately,
        // while keeping any claimed in-flight stream for this exact page alive.
        abortUnclaimedPrefetches();
      }

      observe({cacheHit: !!cached});
      if (cached) {
        setIsCurrentFromCache(true);
        setCurrentPageImages(cached.promptPreview?.pageImages ?? []);
        setSpeechSegments(cached.speechSegments);
        const cues = snapshot.scanText?.some(Boolean) && cached.sourceCues?.some(cue => cue && "top" in cue)
          ? narrationCues(cached.script, cached.speechSegments, [], snapshot.scanRegions, snapshot.scanText)
          : cached.sourceCues ?? [];
        setCliffhangerNote(cached.cliffhangerNote);
        setPromptPreview(
          cached.promptPreview ? { ...cached.promptPreview, fromCache: true } : null,
        );

        saveBookMemory(cacheKey, {
          runningSummary: cached.updatedSummary,
          recentNarrationTail: narrativeTail(cached),
          lastPageKey: snapshot.pageKey,
          incrementPages: !options?.forceRegenerate,
        });

        playFrom(cached.speechSegments, cues);

        void startPrefetchAhead(
          snapshot,
          cached.updatedSummary,
          narrativeTail(cached),
          gen,
        );
        return;
      }

      // 2. Cache miss -> stream LLM and start speaking immediately on first sentence!
      setIsCurrentFromCache(false);
      setPhase("preparing");
      setIsGeneratingScript(true);
      setSpeechSegments([]);
      setCliffhangerNote(undefined);
      setPromptPreview(null);

      activeAbortRef.current?.abort();
      const controller = new AbortController();
      activeAbortRef.current = controller;

      const aiConfig = useSettingsStore.getState().aiConfig;
      const currentSettings = settings;
      const memory = snapshot.pageKey.startsWith("fixed:")
        ? memoryBefore(cacheKey, snapshot.sectionIndex)
        : useStorytellerStore.getState().getBookMemory(cacheKey);

      let earlyPlaybackStarted = false;
      let firstTextShown = false;
      let firstSentenceDone = false;
      let streamCompleted = false;
      let finalResult: StorytellerNarrationResult | null = null;
      const streamState: { pendingResolve: (() => void) | null } = { pendingResolve: null };

      const playRemainingOrAdvance = (result: StorytellerNarrationResult) => {
        if (phaseRef.current === "paused") return;
        const remaining = result.speechSegments.slice(1);
        if (remaining.length > 0) {
          setPhase("playing");
          setSpokenOffset(1);
          ttsSetOnEnd(() => advanceToNextPage(gen, snapshot));
          ttsPlay(remaining);
        } else {
          advanceToNextPage(gen, snapshot);
        }
      };

      try {
        const handlePrompt = (preview: StorytellerPromptPreview) => {
          if (gen === sessionGenRef.current) setPromptPreview(preview);
        };
        const handleScriptStream = (partial: string) => {
          if (gen !== sessionGenRef.current || !isOpenRef.current) return;
          const liveSegs = splitStorytellerSpeech(partial);
          if (liveSegs.length > 0) {
            if (!firstTextShown) {
              firstTextShown = true;
              observe({firstTextMs: Math.round(performance.now() - traceRef.current.started)});
            }
            setSpeechSegments(liveSegs);
          }
        };
        const handleFirstSentence = (firstSentence: string, cue?: StorySourceCue | null) => {
          if (gen !== sessionGenRef.current || !isOpenRef.current || earlyPlaybackStarted || options?.selection) return;
          observe({firstSentenceMs: Math.round(performance.now() - traceRef.current.started)});
          earlyPlaybackStarted = true;
          setSourceCues([cue ?? null]);
          setPhase("playing");
          ownsTTSRef.current = true;
          ttsSetCurrentBook(bookTitle, snapshot.chapterTitle || snapshot.pageLabel, bookId);

          ttsSetOnEnd(() => {
            if (gen !== sessionGenRef.current || !isOpenRef.current) return;
            firstSentenceDone = true;
            if (streamCompleted && finalResult) {
              playRemainingOrAdvance(finalResult);
            } else {
              // First sentence finished slightly before stream completed — wait seamlessly
              setPhase("preparing");
              streamState.pendingResolve = () => {
                if (gen !== sessionGenRef.current || !isOpenRef.current || !finalResult) return;
                playRemainingOrAdvance(finalResult);
              };
            }
          });
          ttsPlay([firstSentence]);
        };

        let streamPromise: Promise<StorytellerNarrationResult>;
        if (claimedInFlight && !claimedInFlight.controller.signal.aborted) {
          const onForegroundAbort = () => claimedInFlight.controller.abort(controller.signal.reason);
          controller.signal.addEventListener("abort", onForegroundAbort, { once: true });
          claimedInFlight.onPrompt = handlePrompt;
          claimedInFlight.onScriptStream = handleScriptStream;
          claimedInFlight.onFirstSentence = handleFirstSentence;
          if (claimedInFlight.promptPreview) handlePrompt(claimedInFlight.promptPreview);
          if (claimedInFlight.partialScript) handleScriptStream(claimedInFlight.partialScript);
          if (claimedInFlight.firstSentence) {
            handleFirstSentence(claimedInFlight.firstSentence.text, claimedInFlight.firstSentence.cue);
          }
          streamPromise = claimedInFlight.resultPromise.finally(() => {
            controller.signal.removeEventListener("abort", onForegroundAbort);
            claimedInFlight.onPrompt = undefined;
            claimedInFlight.onScriptStream = undefined;
            claimedInFlight.onFirstSentence = undefined;
          });
        } else {
          streamPromise = generateStorytellerNarrationStream({
            aiConfig,
            bookTitle,
            snapshot: withEarlierSources(cacheKey,snapshot),
            memory,
            settings: currentSettings,
            signal: controller.signal,
            onPrompt: handlePrompt,
            onScriptStream: handleScriptStream,
            onDispatched: (queuedMs) => {
              if (gen === sessionGenRef.current) observe({queuedMs});
            },
            onFirstSentence: handleFirstSentence,
          });
        }

        finalResult = await streamPromise;
        streamCompleted = true;

        if (gen !== sessionGenRef.current || !isOpenRef.current) return;

        setIsGeneratingScript(false);
        const savedPage = toCachedPage(finalResult);
        saveCachedPage(cacheKey, savedPage);
        saveBookMemory(cacheKey, {
          runningSummary: finalResult.updatedSummary,
          recentNarrationTail: narrativeTail(finalResult),
          lastPageKey: snapshot.pageKey,
          incrementPages: !options?.forceRegenerate,
        });

        setSpeechSegments(finalResult.speechSegments);
        setSourceCues(finalResult.sourceCues ?? []);
        setCliffhangerNote(finalResult.cliffhangerNote);
        setPromptPreview(finalResult.promptPreview ?? null);

        if (streamState.pendingResolve) {
          const cb = streamState.pendingResolve;
          streamState.pendingResolve = null;
          cb();
        } else if (!earlyPlaybackStarted) {
          playFrom(finalResult.speechSegments, finalResult.sourceCues ?? []);
        } else if (firstSentenceDone) {
          playRemainingOrAdvance(finalResult);
        }

        void startPrefetchAhead(
          snapshot,
          finalResult.updatedSummary,
          narrativeTail(finalResult),
          gen,
        );
      } catch (err) {
        if (controller.signal.aborted || gen !== sessionGenRef.current || !isOpenRef.current) {
          return;
        }
        const rawMsg = err instanceof Error ? err.message : String(err);
        const friendlyMsg = /Settings\s*→\s*AI|API key|endpoint|model/i.test(rawMsg)
          ? t("storyteller.needAiConfig")
          : rawMsg;
        observe({error: friendlyMsg});
        setIsGeneratingScript(false);
        setErrorMessage(friendlyMsg);
        setPhase("idle");
        toast.error(friendlyMsg);
      } finally {
        if (activeAbortRef.current === controller) {
          activeAbortRef.current = null;
        }
      }
    },
    [
      abortUnclaimedPrefetches,
      advanceToNextPage,
      cacheKey,
      bookId,
      bookTitle,
      getCachedPage,
      observe,
      saveBookMemory,
      saveCachedPage,
      startPrefetchAhead,
      settings,
      t,
      toCachedPage,
      ttsPlay,
      ttsSetCurrentBook,
      ttsSetOnEnd,
    ],
  );

  const narrateSnapshotRef = useRef(narrateSnapshot);
  narrateSnapshotRef.current = narrateSnapshot;

  const startCurrentVisiblePage = useCallback(
    async (options?: { forceRegenerate?: boolean; sectionIndex?: number; selection?: NarrationSelection }) => {
      const viewer = foliateRef.current;
      if (!viewer) return;
      const gen = ++sessionGenRef.current;
      pausedLocation.current = null;
      const fixedHint = viewer.getFixedPage();
      const targetIndex = fixedHint && fixedHint.count > 0 ? (options?.sectionIndex ?? fixedHint.index) : undefined;
      const preserveKey = !options?.forceRegenerate && targetIndex !== undefined ? `fixed:${targetIndex}` : undefined;
      cancelTimersAndRequests(preserveKey);
      if (ownsTTSRef.current) {
        ttsSetOnEnd(null);
        ttsStop();
        ownsTTSRef.current = false;
      }
      beginTrace();
      currentSnapshotRef.current = null;
      if (fixedHint && fixedHint.count > 0 && targetIndex !== undefined) {
        if (targetIndex >= 0 && targetIndex < fixedHint.count) {
          setPageLabel(`${targetIndex + 1} / ${fixedHint.count}`);
        }
      }
      setPhase("preparing");
      setPromptPreview(null);
      setSpeechSegments([]);
      try {
        const { snapshot, cached } = await readPlaybackPage(viewer, options);
        if (gen !== sessionGenRef.current || !isOpenRef.current) return;
        if (!snapshot) throw new Error("书页尚未就绪，请重新播放此页");
        await narrateSnapshot(snapshot, gen, { ...options, cached });
      } catch (error) {
        if (gen !== sessionGenRef.current) return;
        setErrorMessage(error instanceof Error ? error.message : String(error));
        setPhase("idle");
      }
    },
    [beginTrace, cancelTimersAndRequests, foliateRef, narrateSnapshot, readPlaybackPage, ttsSetOnEnd, ttsStop],
  );
  restartVisible.current = (sectionIndex) => startCurrentVisiblePage({ sectionIndex });

  // Sync big-book double-page spread setting while Storyteller is open
  useEffect(() => {
    if (!isOpen) return;
    if (viewSettings.viewMode === "scroll") return;

    if (settings.preferDoublePageSpread) {
      if ((viewSettings.paginatedLayout ?? "double") !== "double") {
        if (previousPaginatedLayoutRef.current === null) {
          previousPaginatedLayoutRef.current = viewSettings.paginatedLayout ?? "double";
        }
        updateReadSettings({ paginatedLayout: "double" });
      }
    } else if (previousPaginatedLayoutRef.current !== null) {
      const prev = previousPaginatedLayoutRef.current;
      previousPaginatedLayoutRef.current = null;
      updateReadSettings({ paginatedLayout: prev });
    }
  }, [
    isOpen,
    settings.preferDoublePageSpread,
    updateReadSettings,
    viewSettings.paginatedLayout,
    viewSettings.viewMode,
  ]);

  const closeStoryteller = useCallback(() => {
    manualTarget.current = null;
    sessionGenRef.current += 1;
    cancelTimersAndRequests();
    if (ownsTTSRef.current) {
      ownsTTSRef.current = false;
      ttsSetOnEnd(null);
      ttsStop();
    }
    if (previousPaginatedLayoutRef.current !== null) {
      const prev = previousPaginatedLayoutRef.current;
      previousPaginatedLayoutRef.current = null;
      updateReadSettings({ paginatedLayout: prev });
    }
    currentSnapshotRef.current = null;
    setCurrentPageImages([]);
    setPromptPreview(null);
    setIsOpen(false);
    setPhase("idle");
    setErrorMessage(null);
  }, [cancelTimersAndRequests, ttsSetOnEnd, ttsStop, updateReadSettings]);

  const openStoryteller = useCallback(async (selection?: NarrationSelection) => {
    onWillStart?.();
    setIsOpen(true);
    isOpenRef.current = true;
    setErrorMessage(null);

    const needsSpreadSwitch =
      useStorytellerStore.getState().settings.preferDoublePageSpread &&
      viewSettings.viewMode !== "scroll" &&
      (viewSettings.paginatedLayout ?? "double") !== "double";
    if (needsSpreadSwitch) {
      if (previousPaginatedLayoutRef.current === null) {
        previousPaginatedLayoutRef.current = viewSettings.paginatedLayout ?? "double";
      }
      updateReadSettings({ paginatedLayout: "double" });
      await new Promise((resolve) => setTimeout(resolve, 260));
    }

    await startCurrentVisiblePage(selection ? { selection, sectionIndex: selection.pdf?.page } : undefined);
  }, [
    onWillStart,
    startCurrentVisiblePage,
    updateReadSettings,
    viewSettings.paginatedLayout,
    viewSettings.viewMode,
  ]);

  const toggleStoryteller = useCallback(async () => {
    if (isOpenRef.current) {
      closeStoryteller();
      return;
    }
    await openStoryteller();
  }, [closeStoryteller, openStoryteller]);

  const handlePlayPause = useCallback(async () => {
    const phase = phaseRef.current;
    const viewer = foliateRef.current;
    if (phase === "playing" || phase === "turning" || phase === "preparing") {
      const fixed = viewer?.getFixedPage();
      const location = viewer?.getView()?.lastLocation as { cfi?: string } | undefined;
      pausedLocation.current = fixed
        ? { index: currentSnapshotRef.current?.sectionIndex ?? fixed.index }
        : { cfi: location?.cfi };
      if (phase !== "playing") {
        sessionGenRef.current += 1;
        cancelTimersAndRequests();
      }
      phaseRef.current = "paused";
      ttsPause();
      setPhase("paused");
      return;
    }
    const audio = useTTSStore.getState();
    if (phase === "paused") {
      if (resuming.current) return;
      resuming.current = true;
      const gen = sessionGenRef.current;
      try {
        const location = pausedLocation.current;
        if (location?.index !== undefined && viewer?.getFixedPage()?.index !== location.index) {
          await viewer?.goToIndex(location.index);
        } else if (location?.cfi && (viewer?.getView()?.lastLocation as { cfi?: string } | undefined)?.cfi !== location.cfi) {
          await viewer?.goToCFI(location.cfi);
        }
        if (gen !== sessionGenRef.current || !isOpenRef.current) return;
        if (ownsTTSRef.current && audio.totalChunks > 0) {
          setErrorMessage(null);
          setPhase("playing");
          if (audio.playState === "paused") ttsResume();
          else audio.jumpToChunk(audio.currentChunkIndex);
          return;
        }
      } catch (error) {
        if (gen === sessionGenRef.current) setErrorMessage(error instanceof Error ? error.message : String(error));
        return;
      } finally {
        resuming.current = false;
      }
    }
    await startCurrentVisiblePage();
  }, [cancelTimersAndRequests, foliateRef, startCurrentVisiblePage, ttsPause, ttsResume]);

  const handleTurnManualPage = useCallback(
    async (direction: "prev" | "next") => {
      const viewer = foliateRef.current;
      if (!viewer) return;
      const fixed = viewer.getFixedPage();
      const base = manualTarget.current ?? fixed?.index ?? 0;
      const target = base + (direction === "prev" ? -1 : 1);
      if (fixed && (target < 0 || target >= fixed.count)) return;
      if (phaseRef.current === "paused") {
        if (fixed) await viewer.goToIndex(target);
        else if (direction === "prev") viewer.goPrev();
        else viewer.goNext();
        return;
      }
      const gen = ++sessionGenRef.current;
      cancelTimersAndRequests(fixed ? `fixed:${target}` : undefined);
      if (ownsTTSRef.current) {
        ttsSetOnEnd(null);
        ttsStop();
        ownsTTSRef.current = false;
      }
      setPhase("turning");
      setSpeechSegments([]);
      try {
        if (fixed) {
          manualTarget.current = target;
          await Promise.race([
            viewer.goToIndex(target),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error("翻页超时，请重试")), 10_000),
            ),
          ]);
          if (gen !== sessionGenRef.current) return;
          if (viewer.getFixedPage()?.index !== target) throw new Error("无法定位到目标页，请重新翻页");
        } else {
          const moved = waitForRelocateAndSettle();
          if (direction === "prev") viewer.goPrev();
          else viewer.goNext();
          await moved;
        }
      } catch (error) {
        if (gen === sessionGenRef.current) {
          setErrorMessage(error instanceof Error ? error.message : String(error));
          setPhase("idle");
        }
        return;
      } finally {
        if (gen === sessionGenRef.current) manualTarget.current = null;
      }
      if (gen === sessionGenRef.current && isOpenRef.current) {
        await restartVisible.current(fixed ? target : undefined);
      }

    },
    [
      cancelTimersAndRequests,
      foliateRef,
      startCurrentVisiblePage,
      ttsSetOnEnd,
      ttsStop,
      waitForRelocateAndSettle,
    ],
  );

  const handleReplayPage = useCallback(async () => {
    await startCurrentVisiblePage();
  }, [startCurrentVisiblePage]);

  const handleClearCurrentPageCache = useCallback(() => {
    const key = currentSnapshotRef.current?.pageKey || currentPageKey;
    if (!key) return;
    clearNarrationCache(bookId, key);
    setIsCurrentFromCache(false);
    toast.success(t("storyteller.pageCacheCleared"));
    void startCurrentVisiblePage({ forceRegenerate: true });
  }, [bookId, clearNarrationCache, currentPageKey, startCurrentVisiblePage, t]);

  const handleClearAllBookCache = useCallback(() => {
    ++sessionGenRef.current;
    manualTarget.current = null;
    cancelTimersAndRequests();
    if (ownsTTSRef.current) {
      ttsSetOnEnd(null);
      ttsStop();
      ownsTTSRef.current = false;
    }
    clearNarrationCache(bookId);
    setPhase("idle");
    setSpeechSegments([]);
    setSourceCues([]);
    setPromptPreview(null);
    setCurrentPageImages([]);
    setCliffhangerNote(undefined);
    setErrorMessage(null);
    setIsCurrentFromCache(false);
    setPrefetchedAheadCount(0);
    toast.success(t("storyteller.allCacheCleared"));
  }, [bookId, cancelTimersAndRequests, clearNarrationCache, t, ttsSetOnEnd, ttsStop]);

  const handleClearMemory = useCallback(() => {
    clearBookMemory(cacheKey);
    toast.success(t("storyteller.memoryResetDone"));
  }, [cacheKey, clearBookMemory, t]);

  useEffect(() => {
    if (!isOpen || !ttsLastError || !ownsTTSRef.current) return;
    const state = useTTSStore.getState();
    if (state.config.engine === "system" && /Edge TTS/i.test(ttsLastError)) {
      toast.warning(t("storyteller.ttsFallbackWarning"));
    } else if (state.playState === "stopped" && phaseRef.current === "playing") {
      setErrorMessage(ttsLastError);
      setPhase("paused");
      toast.error(ttsLastError);
    }
  }, [isOpen, t, ttsLastError, ttsPlayState]);

  useEffect(() => {
    return () => {
      sessionGenRef.current += 1;
      cancelTimersAndRequests();
      if (ownsTTSRef.current) {
        ownsTTSRef.current = false;
        useTTSStore.getState().setOnEnd(null);
        useTTSStore.getState().stop();
      }
    };
  }, [cancelTimersAndRequests]);

  return {
    isOpen,
    phase,
    pageLabel,
    currentPageKey,
    speechSegments,
    isGeneratingScript,
    currentChunkIndex: spokenOffset + ttsCurrentChunkIndex,
    cliffhangerNote,
    promptPreview,
    currentPageImages,
    isCurrentFromCache,
    isPrefetchingNext,
    prefetchedAheadCount,
    errorMessage,
    ttsPlayState,
    openStoryteller,
    closeStoryteller,
    toggleStoryteller,
    handlePlayPause,
    seekSentence: (index:number) => {
      const snapshot=currentSnapshotRef.current;
      if (!snapshot || !Number.isInteger(index) || index<0 || index>=speechSegments.length) return;
      if (!getCachedPage(cacheKey,snapshot.pageKey)) return;
      const gen=++sessionGenRef.current;
      cancelTimersAndRequests();
      ttsStop();
      ownsTTSRef.current=true;
      setSpokenOffset(index);setPhase("playing");
      ttsSetOnEnd(() => advanceToNextPage(gen, snapshot));
      ttsPlay(speechSegments.slice(index));
    },
    handlePrevPage: () => handleTurnManualPage("prev"),
    handleNextPage: () => handleTurnManualPage("next"),
    handleReplayPage,
    handleClearCurrentPageCache,
    handleClearAllBookCache,
    handleClearMemory,
    notifyRelocate,
  };
}

function useStorytellerTTSOnEnd() {
  return useTTSStore((s) => s.setOnEnd);
}
