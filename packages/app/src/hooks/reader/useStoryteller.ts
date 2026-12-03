import { useReadingReference } from "@/lib/reader/reference-card";
import {useAgent} from "@/lib/reader/agent";
import type { FoliateViewerHandle } from "@/components/reader/FoliateViewer";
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
  generateStorytellerNarration,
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
  return {...snapshot,nearbyReferences,previousPages:Array.from(earlier,([page,text])=>({page,text}))};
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

  const sessionGenRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);
  const prefetchAbortRef = useRef<AbortController | null>(null);
  const currentSnapshotRef = useRef<StorytellerPageSnapshot | null>(null);
  const inFlightPrefetchRef = useRef<Map<string, Promise<StorytellerCachedPage | null>>>(new Map());
  const pendingRelocateResolverRef = useRef<(() => void) | null>(null);
  const pendingRelocateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const turnDelayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previousPaginatedLayoutRef = useRef<ReadSettings["paginatedLayout"] | null>(null);
  const ownsTTSRef = useRef(false);

  useEffect(() => {
    const viewer = foliateRef.current;
    const snapshot = currentSnapshotRef.current;
    const cue = isOpen && settings.highlightSource && (phase === "playing" || phase === "paused")
      ? sourceCues[spokenOffset + ttsCurrentChunkIndex] : null;
    viewer?.highlightStorySource(snapshot?.sectionIndex ?? -1, cue);
    return () => viewer?.highlightStorySource(-1, null);
  }, [isOpen, settings.highlightSource, phase, sourceCues, spokenOffset, ttsCurrentChunkIndex, foliateRef, currentPageKey]);

  const cancelTimersAndRequests = useCallback(() => {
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
    prefetchAbortRef.current?.abort();
    prefetchAbortRef.current = null;
    inFlightPrefetchRef.current.clear();
    setIsPrefetchingNext(false);
  }, []);

  useEffect(() => useStorytellerStore.subscribe((next, previous) => {
    if (next.settings === previous.settings) return;
    const changed = narrationCacheKey(bookId, next.settings) !== narrationCacheKey(bookId, previous.settings);
    if (changed || next.settings.prefetchNextPage !== previous.settings.prefetchNextPage ||
        next.settings.prefetchCount !== previous.settings.prefetchCount) {
      prefetchAbortRef.current?.abort();
      inFlightPrefetchRef.current.clear();
      setPrefetchedAheadCount(0);
    }
  }), [bookId]);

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

  const restartVisible = useRef<(index?: number) => void>(() => {});
  const manualTarget = useRef<number | null>(null);
  const observedIndex = useRef<number | undefined>(undefined);
  const notifyRelocate = useCallback((index?: number) => {
    const changed = index !== undefined && observedIndex.current !== index;
    observedIndex.current = index;
    if (pendingRelocateResolverRef.current) {
      pendingRelocateResolverRef.current();
    } else if (changed && manualTarget.current === null && isOpenRef.current) {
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
      promptPreview: result.promptPreview,
      cachedAt: Date.now(),
    }),
    [],
  );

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
        if (currentSnapshot.pageKey.startsWith("fixed:")) {
          offsets.push(...offsets.map((offset) => -offset).reverse());
        }
        for (const offset of offsets) {
          const sectionIndex = currentSnapshot.sectionIndex + offset;
          if (sectionIndex < 0 || sectionIndex >= currentSnapshot.totalSections) continue;
          if (controller.signal.aborted || gen !== sessionGenRef.current || !isOpenRef.current) {
            break;
          }

          if(!useAgent.getState().images && currentSettings.pageInputMode==="image") break;
          const aheadSnapshot = await foliateRef.current?.getStorytellerPageSnapshot({
            recallPages: currentSettings.listening.recall ? 3 : 0,
            lookaheadPages: !currentSettings.listening.teaser || currentSettings.foreshadowing === "off" ? 0 : currentSettings.spoilerHorizonPages,
            spreadOffset: offset,
            sectionIndex: currentSnapshot.pageKey.startsWith("fixed:") ? sectionIndex : undefined,
            pageInputMode: currentSettings.pageInputMode,
            imageQuality: currentSettings.imageQuality,
          });

          if (!aheadSnapshot || controller.signal.aborted || gen !== sessionGenRef.current) {
            break;
          }

          if (aheadSnapshot.pageImages?.length && !useAgent.getState().images) continue;

          const existing = useStorytellerStore
            .getState()
            .getCachedPage(cacheKey, aheadSnapshot.pageKey);
          const warmFirstSentence = (script:string) => {
            const config=useTTSStore.getState().config;
            const first=splitStorytellerSpeech(script)[0];
            if (first && config.engine==="openai-compatible" && config.openaiTtsEndpoint==="audio-speech") {
              void fetchOpenAITTSAudio(first,config,controller.signal).catch(() => {});
            }
          };
          if (existing) {
            warmFirstSentence(existing.script);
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
          const promise = generateStorytellerNarration({
            aiConfig,
            bookTitle,
            snapshot: withEarlierSources(cacheKey,aheadSnapshot),
            memory: offset > 0 ? anticipatedMemory : memoryBefore(cacheKey, sectionIndex),
            settings: currentSettings,
            signal: controller.signal,
          })
            .then((res) => {
              const cached = toCachedPage(res);
              if (!controller.signal.aborted && gen === sessionGenRef.current) {
                saveCachedPage(cacheKey, cached);
              }
              return cached;
            })
            .catch(() => null);

          inFlightPrefetchRef.current.set(aheadSnapshot.pageKey, promise);
          const generated = await promise;
          if (inFlightPrefetchRef.current.get(aheadSnapshot.pageKey) === promise) {
            inFlightPrefetchRef.current.delete(aheadSnapshot.pageKey);
          }

          if (!generated || controller.signal.aborted || gen !== sessionGenRef.current) {
            break;
          }

          readyCount += 1;
          setPrefetchedAheadCount(readyCount);
          warmFirstSentence(generated.script);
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

  const handleAudioEndRef = useRef<() => void>(() => {});

  const advanceToNextPage = useCallback(
    (gen: number, prevSnapshot: StorytellerPageSnapshot | null) => {
      if (!isOpenRef.current || gen !== sessionGenRef.current) return;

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
          if (!viewer) return;
          const moved = waitForRelocateAndSettle();
          if (prevSnapshot?.pageKey.startsWith("fixed:")) viewer.goToIndex(prevSnapshot.sectionIndex + 1);
          else viewer.goNext();
          await moved;
          if (gen !== sessionGenRef.current || !isOpenRef.current) return;

          const curSettings = useStorytellerStore.getState().settings;
          const nextSnapshot = await viewer.getStorytellerPageSnapshot({
            recallPages: curSettings.listening.recall ? 3 : 0,
            lookaheadPages: !curSettings.listening.teaser || curSettings.foreshadowing === "off" ? 0 : curSettings.spoilerHorizonPages,
            pageInputMode: curSettings.pageInputMode,
            imageQuality: curSettings.imageQuality,
          });
          if (gen !== sessionGenRef.current || !isOpenRef.current) return;

          if (!nextSnapshot || nextSnapshot.pageKey === prevSnapshot?.pageKey) {
            ownsTTSRef.current = false;
            ttsSetOnEnd(null);
            setPhase("completed");
            toast.success(t("storyteller.completed"));
            return;
          }

          await narrateSnapshotRef.current(nextSnapshot, gen);
        })().catch((error) => {
          if (gen !== sessionGenRef.current) return;
          setErrorMessage(error instanceof Error ? error.message : String(error));
          setPhase("idle");
        });
      }, delayMs);
    },
    [foliateRef, t, ttsSetOnEnd, waitForRelocateAndSettle],
  );

  const narrateSnapshot = useCallback(
    async (
      snapshot: StorytellerPageSnapshot,
      gen: number,
      options?: { forceRegenerate?: boolean },
    ) => {
      if (gen !== sessionGenRef.current || !isOpenRef.current) return;

      currentSnapshotRef.current = snapshot;
      setCurrentPageKey(snapshot.pageKey);
      setSourceCues([]);
      setPageLabel(snapshot.pageLabel);
      setCurrentPageImages(snapshot.pageImages ?? []);
      setErrorMessage(null);
      setSpokenOffset(0);

      // 1. Check persistent cache first (unless explicitly cleared/forced)
      let cached: StorytellerCachedPage | null = null;
      if (!options?.forceRegenerate) {
        cached = getCachedPage(cacheKey, snapshot.pageKey);
        if (!cached) {
          const inFlight = inFlightPrefetchRef.current.get(snapshot.pageKey);
          if (inFlight) {
            setPhase("preparing");
            cached = await inFlight;
          }
        }
      }

      if (gen !== sessionGenRef.current || !isOpenRef.current) return;

      if (cached) {
        setIsCurrentFromCache(true);
        setCurrentPageImages(cached.promptPreview?.pageImages ?? []);
        setSpeechSegments(cached.speechSegments);
        if (snapshot.scanText?.some(Boolean) && cached.sourceCues?.some(cue => cue && "top" in cue)) {
          setSourceCues(narrationCues(cached.script, cached.speechSegments, [], snapshot.scanRegions, snapshot.scanText));
        } else setSourceCues(cached.sourceCues ?? []);
        setCliffhangerNote(cached.cliffhangerNote);
        setPromptPreview(
          cached.promptPreview ? { ...cached.promptPreview, fromCache: true } : null,
        );
        setPhase("playing");

        saveBookMemory(cacheKey, {
          runningSummary: cached.updatedSummary,
          recentNarrationTail: narrativeTail(cached),
          lastPageKey: snapshot.pageKey,
          incrementPages: !options?.forceRegenerate,
        });

        ownsTTSRef.current = true;
        ttsSetCurrentBook(bookTitle, snapshot.chapterTitle || snapshot.pageLabel, bookId);
        handleAudioEndRef.current = () => advanceToNextPage(gen, snapshot);
        ttsSetOnEnd(() => handleAudioEndRef.current());
        ttsPlay(cached.speechSegments);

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
      let firstSentenceDone = false;
      let streamCompleted = false;
      let finalResult: StorytellerNarrationResult | null = null;
      const streamState: { pendingResolve: (() => void) | null } = { pendingResolve: null };

      const playRemainingOrAdvance = (result: StorytellerNarrationResult) => {
        const remaining = result.speechSegments.slice(1);
        if (remaining.length > 0) {
          setPhase("playing");
          setSpokenOffset(1);
          handleAudioEndRef.current = () => advanceToNextPage(gen, snapshot);
          ttsSetOnEnd(() => handleAudioEndRef.current());
          ttsPlay(remaining);
        } else {
          advanceToNextPage(gen, snapshot);
        }
      };

      try {
        const streamPromise = generateStorytellerNarrationStream({
          aiConfig,
          bookTitle,
          snapshot: withEarlierSources(cacheKey,snapshot),
          memory,
          settings: currentSettings,
          signal: controller.signal,
          onPrompt: (preview) => {
            if (gen === sessionGenRef.current) setPromptPreview(preview);
          },
          onScriptStream: (partial) => {
            if (gen !== sessionGenRef.current || !isOpenRef.current) return;
            const liveSegs = splitStorytellerSpeech(partial);
            if (liveSegs.length > 0) {
              setSpeechSegments(liveSegs);
            }
          },
          onFirstSentence: (firstSentence, cue) => {
            if (gen !== sessionGenRef.current || !isOpenRef.current || earlyPlaybackStarted) return;
            earlyPlaybackStarted = true;
            setSourceCues([cue ?? null]);
            setPhase("playing");
            ownsTTSRef.current = true;
            ttsSetCurrentBook(bookTitle, snapshot.chapterTitle || snapshot.pageLabel, bookId);

            handleAudioEndRef.current = () => {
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
            };

            ttsSetOnEnd(() => handleAudioEndRef.current());
            ttsPlay([firstSentence]);
          },
        });

        finalResult = await streamPromise;
        streamCompleted = true;

        if (gen !== sessionGenRef.current || !isOpenRef.current) return;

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
          setPhase("playing");
          setSpokenOffset(0);
          ownsTTSRef.current = true;
          ttsSetCurrentBook(bookTitle, snapshot.chapterTitle || snapshot.pageLabel, bookId);
          handleAudioEndRef.current = () => advanceToNextPage(gen, snapshot);
          ttsSetOnEnd(() => handleAudioEndRef.current());
          ttsPlay(finalResult.speechSegments);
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
      advanceToNextPage,
      cacheKey,
      bookId,
      bookTitle,
      getCachedPage,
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
    async (options?: { forceRegenerate?: boolean; sectionIndex?: number }) => {
      const viewer = foliateRef.current;
      if (!viewer) return;
      const gen = ++sessionGenRef.current;
      cancelTimersAndRequests();
      if (ownsTTSRef.current) {
        ttsSetOnEnd(null);
        ttsStop();
        ownsTTSRef.current = false;
      }
      currentSnapshotRef.current = null;
      setPhase("preparing");
      setPromptPreview(null);
      setSpeechSegments([]);
      const curSettings = useStorytellerStore.getState().settings;
      try {
        const snapshot = await viewer.getStorytellerPageSnapshot({
          sectionIndex: options?.sectionIndex,
          recallPages: curSettings.listening.recall ? 3 : 0,
            lookaheadPages: !curSettings.listening.teaser || curSettings.foreshadowing === "off" ? 0 : curSettings.spoilerHorizonPages,
          pageInputMode: curSettings.pageInputMode,
          imageQuality: curSettings.imageQuality,
        });
        if (gen !== sessionGenRef.current || !isOpenRef.current) return;
        if (!snapshot) throw new Error("书页尚未就绪，请重新播放此页");
        await narrateSnapshot(snapshot, gen, options);
      } catch (error) {
        if (gen !== sessionGenRef.current) return;
        setErrorMessage(error instanceof Error ? error.message : String(error));
        setPhase("idle");
      }
    },
    [cancelTimersAndRequests, foliateRef, narrateSnapshot, ttsSetOnEnd, ttsStop],
  );
  restartVisible.current = sectionIndex => { void startCurrentVisiblePage({ sectionIndex }); };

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
    setIsOpen(false);
    setPhase("idle");
    setErrorMessage(null);
  }, [cancelTimersAndRequests, ttsSetOnEnd, ttsStop, updateReadSettings]);

  const openStoryteller = useCallback(async () => {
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

    await startCurrentVisiblePage();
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
    if (phaseRef.current === "playing") {
      if (turnDelayTimerRef.current) {
        clearTimeout(turnDelayTimerRef.current);
        turnDelayTimerRef.current = null;
      }
      ttsPause();
      setPhase("paused");
      return;
    }
    if (phaseRef.current === "turning" || phaseRef.current === "preparing") {
      sessionGenRef.current += 1;
      cancelTimersAndRequests();
      ttsPause();
      setPhase("paused");
      return;
    }
    if (phaseRef.current === "paused" && ttsPlayState === "paused") {
      ttsResume();
      setPhase("playing");
      return;
    }
    await startCurrentVisiblePage();
  }, [cancelTimersAndRequests, startCurrentVisiblePage, ttsPause, ttsPlayState, ttsResume]);

  const handleTurnManualPage = useCallback(
    async (direction: "prev" | "next") => {
      const viewer = foliateRef.current;
      if (!viewer) return;
      const fixed = viewer.getFixedPage();
      const base = manualTarget.current ?? fixed?.index ?? 0;
      const target = base + (direction === "prev" ? -1 : 1);
      if (fixed && (target < 0 || target >= fixed.count)) return;
      const gen = ++sessionGenRef.current;
      cancelTimersAndRequests();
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
          await viewer.goToIndex(target);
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
      if (gen === sessionGenRef.current && isOpenRef.current) await restartVisible.current();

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
  }, [isOpen, t, ttsLastError]);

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
      handleAudioEndRef.current=()=>advanceToNextPage(gen,snapshot);
      ttsSetOnEnd(()=>handleAudioEndRef.current());ttsPlay(speechSegments.slice(index));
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
