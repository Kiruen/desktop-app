import { create } from "zustand";
import {
  DEFAULT_STORYTELLER_SETTINGS,
  type StorytellerBookMemory,
  type StorytellerCachedPage,
  type StorytellerSettings,
} from "../storyteller/types";
import { withPersist } from "./persist";

export interface StorytellerState {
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
    spoilerHorizonPages: Math.max(1, Math.min(5, Math.round(merged.spoilerHorizonPages || 2))),
    pageTurnDelayMs: Math.max(0, Math.min(3000, Math.round(merged.pageTurnDelayMs ?? 500))),
    prefetchCount: Math.max(1, Math.min(5, Math.round(merged.prefetchCount || 3))),
  };
}

export const useStorytellerStore = create<StorytellerState>()(
  withPersist<StorytellerState>(
    "storyteller",
    (set, get) => ({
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
    (persisted) => ({
      ...persisted,
      settings: normalizeSettings((persisted as StorytellerState).settings),
      memoriesByBook: (persisted as StorytellerState).memoriesByBook ?? {},
      cachedPagesByBook: (persisted as StorytellerState).cachedPagesByBook ?? {},
    }),
  ),
);
