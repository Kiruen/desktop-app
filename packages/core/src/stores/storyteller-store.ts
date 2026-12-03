import { normalizeListening } from "../storyteller/listening";
import { create } from "zustand";
import {
  DEFAULT_STORYTELLER_SETTINGS,
  narrationCacheKey,
  type StorytellerBookMemory,
  type StorytellerCachedPage,
  type StorytellerSettings,
} from "../storyteller/types";
import { withPersist } from "./persist";

export interface StorytellerState {
  cacheVersion: number;
  clearNarrationCache: (bookId: string, pageKey?: string) => void;
  settings: StorytellerSettings;
  memoriesByBook: Record<string, StorytellerBookMemory>;
  cachedPagesByBook: Record<string, Record<string, StorytellerCachedPage>>;
  _hasHydrated: boolean;

  updateSettings: (updates: Partial<StorytellerSettings>) => void;
  resetSettings: () => void;
  getBookMemory: (bookId: string) => StorytellerBookMemory | null;
  saveBookMemory: (
    bookId: string,
    updates: {
      runningSummary: string;
      recentNarrationTail: string;
      lastPageKey: string;
      incrementPages?: boolean;
    },
  ) => StorytellerBookMemory;
  clearBookMemory: (bookId: string) => void;

  getCachedPage: (bookId: string, pageKey: string) => StorytellerCachedPage | null;
  saveCachedPage: (bookId: string, page: StorytellerCachedPage) => void;
  clearCachedPage: (bookId: string, pageKey: string) => void;
  clearAllBookCache: (bookId: string) => void;
}

function normalizeSettings(raw?: Partial<StorytellerSettings>): StorytellerSettings {
  const merged = { ...DEFAULT_STORYTELLER_SETTINGS, ...(raw ?? {}) };
  return {
    ...merged,
    listening: normalizeListening(raw?.listening ?? {teaser:merged.foreshadowing === "off" ? 0 : merged.foreshadowing === "every-page" ? 7 : 3}),
    perspective: merged.perspective === "third" ? "third" : "original",
    panelOpacity: Math.max(0.35, Math.min(1, merged.panelOpacity || 1)),
    panelPosition: {
      x: Math.max(0, Math.min(1, merged.panelPosition?.x ?? 0.5)),
      y: Math.max(0, Math.min(1, merged.panelPosition?.y ?? 1)),
    },
    spoilerHorizonPages: merged.spoilerHorizonPages < 10 ? 100 : Math.max(10,Math.min(400,Math.round(merged.spoilerHorizonPages || 100))),
    pageTurnDelayMs: Math.max(0, Math.min(3000, Math.round(merged.pageTurnDelayMs ?? 500))),
    prefetchCount: Math.max(1, Math.min(5, Math.round(merged.prefetchCount || 3))),
  };
}

export const useStorytellerStore = create<StorytellerState>()(
  withPersist<StorytellerState>(
    "storyteller",
    (set, get) => ({
      cacheVersion: 1,
      clearNarrationCache: (bookId, pageKey) => set(state => {
        const pages = { ...state.cachedPagesByBook };
        const memories = { ...state.memoriesByBook };
        const prefix = "[" + JSON.stringify(bookId) + ",";
        for (const scope of new Set([...Object.keys(pages), ...Object.keys(memories)])) {
          if (scope !== bookId && !scope.startsWith(prefix)) continue;
          if (!pageKey || memories[scope]?.lastPageKey === pageKey) delete memories[scope];
          if (!pageKey) delete pages[scope];
          else if (pages[scope]?.[pageKey]) {
            pages[scope] = { ...pages[scope] };
            delete pages[scope][pageKey];
          }
        }
        return { cachedPagesByBook: pages, memoriesByBook: memories };
      }),
      settings: DEFAULT_STORYTELLER_SETTINGS,
      memoriesByBook: {},
      cachedPagesByBook: {},
      _hasHydrated: false,

      updateSettings: (updates) =>
        set((state) => ({
          settings: normalizeSettings({ ...state.settings, ...updates }),
        })),

      resetSettings: () => set({ settings: DEFAULT_STORYTELLER_SETTINGS }),

      getBookMemory: (bookId) => {
        if (!bookId) return null;
        return get().memoriesByBook[bookId] ?? null;
      },

      saveBookMemory: (bookId, updates) => {
        const prev = get().memoriesByBook[bookId];
        const next: StorytellerBookMemory = {
          bookId,
          runningSummary: updates.runningSummary,
          recentNarrationTail: updates.recentNarrationTail,
          lastPageKey: updates.lastPageKey,
          pagesReadCount: (prev?.pagesReadCount ?? 0) + (updates.incrementPages === false ? 0 : 1),
          updatedAt: Date.now(),
        };
        set((state) => ({
          memoriesByBook: {
            ...state.memoriesByBook,
            [bookId]: next,
          },
        }));
        return next;
      },

      clearBookMemory: (bookId) =>
        set((state) => {
          const rest = { ...state.memoriesByBook };
          delete rest[bookId];
          return { memoriesByBook: rest };
        }),

      getCachedPage: (bookId, pageKey) => {
        if (!bookId || !pageKey) return null;
        return get().cachedPagesByBook[bookId]?.[pageKey] ?? null;
      },

      saveCachedPage: (bookId, page) => {
        if (!bookId || !page.pageKey) return;
        set((state) => ({
          cachedPagesByBook: {
            ...state.cachedPagesByBook,
            [bookId]: {
              ...(state.cachedPagesByBook[bookId] ?? {}),
              [page.pageKey]: page,
            },
          },
        }));
      },

      clearCachedPage: (bookId, pageKey) => {
        if (!bookId || !pageKey) return;
        set((state) => {
          const bookCache = state.cachedPagesByBook[bookId];
          if (!bookCache || !(pageKey in bookCache)) return state;
          const nextBookCache = { ...bookCache };
          delete nextBookCache[pageKey];
          return {
            cachedPagesByBook: {
              ...state.cachedPagesByBook,
              [bookId]: nextBookCache,
            },
          };
        });
      },

      clearAllBookCache: (bookId) => {
        if (!bookId) return;
        set((state) => {
          const rest = { ...state.cachedPagesByBook };
          delete rest[bookId];
          return { cachedPagesByBook: rest };
        });
      },
    }),
    {},
    (persisted) => {
      const settings = normalizeSettings(persisted.settings);
      function migrate<T>(records: Record<string, T> = {}): Record<string, T> {
        if (persisted.cacheVersion === 1) return records;
        return Object.fromEntries(Object.entries(records).map(([book, entry]) =>
          [narrationCacheKey(book, settings), entry]));
      }
      return { ...persisted, cacheVersion: 1, settings,
        memoriesByBook: migrate(persisted.memoriesByBook),
        cachedPagesByBook: migrate(persisted.cachedPagesByBook) };
    },
  ),
);
