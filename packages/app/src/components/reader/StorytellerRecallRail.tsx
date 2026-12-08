import { useStorytellerStore } from "@app/core/stores";
import type { StorytellerCachedPage } from "@app/core/storyteller";
import { GripHorizontal, Pin, PinOff } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

type Position = { x: number; y: number };
type RecallReference = { page: number; text: string; kind: "recall" | "teaser" };
type RecallEntry = {
  pageKey: string;
  pageLabel: string;
  summary: string;
  cliffhangerNote?: string;
  references: RecallReference[];
  cachedAt: number;
};
type RailState = { position: Position; pinnedPageKeys: string[]; entries: RecallEntry[] };

const DEFAULT_POSITION: Position = { x: 1, y: 0.3 };

function storageKey(bookId: string) {
  return `reader-storyteller-recall:${bookId}`;
}

function readRailState(bookId: string): RailState {
  try {
    const raw = localStorage.getItem(storageKey(bookId));
    if (!raw) return { position: DEFAULT_POSITION, pinnedPageKeys: [], entries: [] };
    const value = JSON.parse(raw) as Partial<RailState>;
    const x = Number(value.position?.x);
    const y = Number(value.position?.y);
    return {
      position: {
        x: Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : DEFAULT_POSITION.x,
        y: Number.isFinite(y) ? Math.max(0, Math.min(1, y)) : DEFAULT_POSITION.y,
      },
      pinnedPageKeys: Array.isArray(value.pinnedPageKeys)
        ? value.pinnedPageKeys.filter((key): key is string => typeof key === "string")
        : [],
      entries: Array.isArray(value.entries)
        ? value.entries.filter((entry): entry is RecallEntry =>
            !!entry && typeof entry.pageKey === "string" && typeof entry.pageLabel === "string" &&
            typeof entry.summary === "string" && Number.isFinite(entry.cachedAt),
          ).map((entry) => ({
            ...entry,
            references: Array.isArray(entry.references) ? entry.references : [],
            cliffhangerNote: typeof entry.cliffhangerNote === "string" ? entry.cliffhangerNote : undefined,
          }))
        : [],
    };
  } catch {
    return { position: DEFAULT_POSITION, pinnedPageKeys: [], entries: [] };
  }
}

function pageOrdinal(pageKey: string, pageLabel: string): number | null {
  const labelMatch = /\d+/u.exec(pageLabel);
  if (labelMatch) return Math.max(0, Number(labelMatch[0]) - 1);
  const keyMatch = /^(?:fixed|reflow):(\d+)/u.exec(pageKey);
  return keyMatch ? Number(keyMatch[1]) : null;
}

function toRecallEntry(page: StorytellerCachedPage): RecallEntry {
  return {
    pageKey: page.pageKey,
    pageLabel: page.pageLabel,
    summary: (page.updatedSummary || page.speechSegments.slice(0, 2).join(" ") || page.script).trim().slice(0, 360),
    cliffhangerNote: page.cliffhangerNote?.trim().slice(0, 100) || undefined,
    references: (page.references ?? []).slice(0, 3).map(({ page, text, kind }) => ({
      page,
      text: text.trim().slice(0, 180),
      kind,
    })),
    cachedAt: page.cachedAt,
  };
}

function readBookCaches(bookId: string, cachedPagesByBook: Record<string, Record<string, StorytellerCachedPage>>) {
  const pages = new Map<string, RecallEntry>();
  for (const [scope, cache] of Object.entries(cachedPagesByBook)) {
    let owner = scope;
    try {
      const parsed = JSON.parse(scope) as unknown;
      if (Array.isArray(parsed) && typeof parsed[0] === "string") owner = parsed[0];
    } catch {
      // Legacy cache scopes used the book ID directly.
    }
    if (owner !== bookId) continue;
    for (const page of Object.values(cache)) {
      if (!page.pageKey) continue;
      const entry = toRecallEntry(page);
      const previous = pages.get(entry.pageKey);
      if (!previous || entry.cachedAt >= previous.cachedAt) pages.set(entry.pageKey, entry);
    }
  }
  return [...pages.values()];
}

function mergeEntries(saved: RecallEntry[], cached: RecallEntry[]) {
  const pages = new Map(saved.map((entry) => [entry.pageKey, entry]));
  for (const entry of cached) {
    const previous = pages.get(entry.pageKey);
    if (!previous || entry.cachedAt >= previous.cachedAt) pages.set(entry.pageKey, entry);
  }
  return [...pages.values()];
}

export function StorytellerRecallRail({
  bookId,
  pageKey,
  pageLabel,
  currentSummary,
  speechSegments,
  zh,
}: {
  bookId: string;
  pageKey: string;
  pageLabel: string;
  currentSummary?: string;
  speechSegments: string[];
  zh: boolean;
}) {
  const cachedPagesByBook = useStorytellerStore((state) => state.cachedPagesByBook);
  const [state, setState] = useState<RailState>(() => readRailState(bookId));
  const [dragPosition, setDragPosition] = useState<Position | null>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ clientX: number; clientY: number; position: Position } | null>(null);
  const cachedEntries = useMemo(
    () => readBookCaches(bookId, cachedPagesByBook),
    [bookId, cachedPagesByBook],
  );

  useEffect(() => {
    setState((previous) => {
      const entries = mergeEntries(previous.entries, cachedEntries);
      return entries.length === previous.entries.length && entries.every((entry, index) =>
        entry.pageKey === previous.entries[index]?.pageKey && entry.cachedAt === previous.entries[index]?.cachedAt,
      ) ? previous : { ...previous, entries };
    });
  }, [cachedEntries]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey(bookId), JSON.stringify(state));
    } catch {
      // Keep the rail usable if storage is full or unavailable.
    }
  }, [bookId, state]);

  const currentOrdinal = pageOrdinal(pageKey, pageLabel);
  const mergedEntries = mergeEntries(state.entries, cachedEntries);
  const hasCurrentEntry = mergedEntries.some((entry) => entry.pageKey === pageKey);
  const liveEntry = pageKey && pageLabel && !hasCurrentEntry
    ? {
        pageKey,
        pageLabel,
        summary: currentSummary?.trim() || speechSegments.slice(0, 2).join(" ").trim(),
        references: [],
        cachedAt: Date.now(),
      }
    : null;
  const visibleEntries = mergedEntries
    .concat(liveEntry ? [liveEntry] : [])
    .filter((entry) => {
      const ordinal = pageOrdinal(entry.pageKey, entry.pageLabel);
      return currentOrdinal == null || ordinal == null || ordinal <= currentOrdinal;
    })
    .sort((a, b) => {
      const aPinned = state.pinnedPageKeys.includes(a.pageKey);
      const bPinned = state.pinnedPageKeys.includes(b.pageKey);
      if (aPinned !== bPinned) return aPinned ? -1 : 1;
      const aOrdinal = pageOrdinal(a.pageKey, a.pageLabel);
      const bOrdinal = pageOrdinal(b.pageKey, b.pageLabel);
      if (currentOrdinal != null && aOrdinal != null && bOrdinal != null) {
        const distance = Math.abs(aOrdinal - currentOrdinal) - Math.abs(bOrdinal - currentOrdinal);
        if (distance) return distance;
        return bOrdinal - aOrdinal;
      }
      return b.cachedAt - a.cachedAt;
    });

  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  const moveTo = (clientX: number, clientY: number) => {
    const rail = railRef.current;
    const parent = rail?.parentElement;
    if (!rail || !parent || !dragRef.current) return state.position;
    const start = dragRef.current;
    return {
      x: clamp(start.position.x + (clientX - start.clientX) / Math.max(1, parent.clientWidth - rail.offsetWidth)),
      y: clamp(start.position.y + (clientY - start.clientY) / Math.max(1, parent.clientHeight - rail.offsetHeight)),
    };
  };

  const position = dragPosition ?? state.position;
  const togglePin = (key: string) => setState((previous) => ({
    ...previous,
    pinnedPageKeys: previous.pinnedPageKeys.includes(key)
      ? previous.pinnedPageKeys.filter((item) => item !== key)
      : [...previous.pinnedPageKeys, key],
  }));

  return (
    <div
      ref={railRef}
      tabIndex={0}
      data-story-recall-rail=""
      className="pointer-events-auto absolute z-10 flex w-[min(18rem,45vw)] max-w-full flex-col overflow-hidden rounded-xl border border-border/70 bg-background/95 text-foreground shadow-xl backdrop-blur-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-500"
      style={{
        left: `${position.x * 100}%`,
        top: `${position.y * 100}%`,
        transform: `translate(${-position.x * 100}%, ${-position.y * 100}%)`,
        maxHeight: "min(58vh, 34rem)",
      }}
      onPointerDown={(event) => {
        const target = event.target as Element;
        if (event.button !== 0 || !event.isPrimary || !target.closest("[data-recall-grip]") || target.closest("button")) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        dragRef.current = { clientX: event.clientX, clientY: event.clientY, position };
      }}
      onPointerMove={(event) => {
        if (dragRef.current) setDragPosition(moveTo(event.clientX, event.clientY));
      }}
      onPointerUp={(event) => {
        const nextPosition = dragRef.current ? moveTo(event.clientX, event.clientY) : null;
        dragRef.current = null;
        if (nextPosition) setState((previous) => ({ ...previous, position: nextPosition }));
        setDragPosition(null);
      }}
      onLostPointerCapture={() => { dragRef.current = null; setDragPosition(null); }}
    >
      <div data-recall-grip="" className="flex touch-none cursor-grab items-center justify-between border-b border-border/60 px-3 py-2 active:cursor-grabbing">
        <div className="flex min-w-0 items-center gap-2 text-xs font-semibold">
          <GripHorizontal size={15} className="shrink-0 text-muted-foreground" />
          <span>{zh ? "前情与关键线索" : "Story so far"}</span>
        </div>
        <span className="shrink-0 text-[10px] text-muted-foreground">{visibleEntries.length}</span>
      </div>
      <div className="min-h-0 space-y-2 overflow-y-auto p-2">
        {visibleEntries.length ? visibleEntries.map((entry) => {
          const pinned = state.pinnedPageKeys.includes(entry.pageKey);
          return (
            <article key={entry.pageKey} className="rounded-lg border border-border/60 bg-muted/30 p-2.5">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-[10px] font-medium tabular-nums text-muted-foreground">{entry.pageLabel}</span>
                <button
                  type="button"
                  title={pinned ? (zh ? "取消置顶" : "Unpin") : (zh ? "置顶这条记忆" : "Pin this memory")}
                  aria-label={pinned ? (zh ? "取消置顶" : "Unpin") : (zh ? "置顶这条记忆" : "Pin this memory")}
                  aria-pressed={pinned}
                  className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                  onClick={() => togglePin(entry.pageKey)}
                >
                  {pinned ? <Pin size={13} /> : <PinOff size={13} />}
                </button>
              </div>
              <p className="whitespace-pre-wrap break-words text-[11px] leading-relaxed">{entry.summary || (zh ? "本页要点生成中…" : "Page summary is being prepared…")}</p>
              {entry.cliffhangerNote && <p className="mt-1 border-l-2 border-amber-500/60 pl-2 text-[10px] leading-relaxed text-amber-700 dark:text-amber-300">{entry.cliffhangerNote}</p>}
              {entry.references.map((reference, index) => (
                <p key={`${reference.page}-${index}`} className="mt-1 border-l-2 border-sky-500/50 pl-2 text-[10px] leading-relaxed text-muted-foreground">
                  {zh ? `${reference.kind === "recall" ? "回顾" : "线索"} · 第 ${reference.page} 页：` : `${reference.kind === "recall" ? "Recall" : "Clue"} · p. ${reference.page}: `}{reference.text}
                </p>
              ))}
            </article>
          );
        }) : (
          <p className="px-2 py-4 text-center text-[11px] leading-relaxed text-muted-foreground">
            {zh ? "说书后，前情摘要和相关线索会按页码出现在这里。" : "Summaries and related clues will appear here as you listen."}
          </p>
        )}
      </div>
    </div>
  );
}
