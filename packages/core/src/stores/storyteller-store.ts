import { normalizeListening } from "../storyteller/listening";
import { create } from "zustand";
import {
  DEFAULT_STORYTELLER_SETTINGS,
  narrationCacheKey,
  type StorytellerBookMemory,
  type StorytellerCachedPage,
  type StorytellerSettings,
} from "../storyteller/types";
import { withPersist, debouncedSave, loadFromFS, trackStorageWrite } from "./persist";
import { deleteArchivedPage, loadArchivedPages, storeArchivedPage } from "../storyteller/history";

export interface StorytellerState {
  cacheVersion: number;
  archiveRecovery?: Record<string,StorytellerCachedPage | null>;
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
  recordArchive: (scope:string,id:string,page:StorytellerCachedPage | null, failed:boolean)=>void;
  clearCachedPage: (bookId: string, pageKey: string) => void;
  clearAllBookCache: (bookId: string) => void;
}

function normalizeSettings(raw?: Partial<StorytellerSettings>): StorytellerSettings {
  const merged = { ...DEFAULT_STORYTELLER_SETTINGS, ...(raw ?? {}) };
  return {
    ...merged,
    listening: normalizeListening(raw?.listening ?? {teaser:merged.foreshadowing === "off" ? 0 : merged.foreshadowing === "every-page" ? 7 : 3}),
    perspective: ["first", "second", "third"].includes(merged.perspective) ? merged.perspective : "original",
    subtitleScale: Math.max(0.5, Math.min(2.5, Number(merged.subtitleScale) || 1)),
    subtitleHeight: typeof merged.subtitleHeight === "number" && Number.isFinite(merged.subtitleHeight)
      ? Math.max(32, merged.subtitleHeight) : undefined,
    crossPageOverlap: Boolean(merged.crossPageOverlap),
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

let writes = Promise.resolve();
function archiveWrite(action: () => Promise<void>) {
  writes = writes.then(action,action);
  trackStorageWrite(writes);
}

let projected: { cacheVersion:number; settings:StorytellerSettings; archiveRecovery?: StorytellerState["archiveRecovery"] } | undefined;
function snapshot(state: StorytellerState) {
  if (!projected || projected.settings !== state.settings || projected.archiveRecovery !== state.archiveRecovery) {
    projected = {cacheVersion:1,settings:state.settings,archiveRecovery:state.archiveRecovery};
  }
  return projected;
}

async function restore(legacy: Partial<StorytellerState>): Promise<Partial<StorytellerState>> {
  const pages: StorytellerState["cachedPagesByBook"] = {};
  const recovery = {...legacy.archiveRecovery};
  try {
    for (const entry of await loadArchivedPages()) (pages[entry.scope] ??= {})[entry.page.pageKey] = entry.page;
  } catch (error) { console.warn("Narration cache storage",error); }
  for (const [scope,book] of Object.entries(legacy.cachedPagesByBook ?? {})) {
    for (const page of Object.values(book)) recovery[JSON.stringify([scope,page.pageKey])] = page;
  }
  for (const [key, original] of Object.entries(recovery)) {
    const [scope,id] = JSON.parse(key) as [string,string];
    const book = pages[scope] ??= {};
    if (original) book[id] = original;
    else delete book[id];
    try {
      if (original) book[id] = await storeArchivedPage(scope, original);
      else await deleteArchivedPage(scope,id);
      delete recovery[key];
    } catch (error) {console.warn("Keeping local narration recovery entry",error);}
  }
  const memories = await loadFromFS<StorytellerState["memoriesByBook"]>("storyteller-memory");
  const merged = {...legacy.memoriesByBook,...memories};
  if (legacy.memoriesByBook && Object.keys(legacy.memoriesByBook).length) debouncedSave("storyteller-memory",merged);
  return {...legacy,cachedPagesByBook:pages,archiveRecovery:recovery,memoriesByBook:merged};
}

function writePage(scope: string, pageKey: string, page: StorytellerCachedPage | null) {
  archiveWrite(async () => {
    const key = JSON.stringify([scope,pageKey]);
    let compact: StorytellerCachedPage | undefined;
    try {
      if (page) compact = await storeArchivedPage(scope,page);
      else await deleteArchivedPage(scope,pageKey);
    } catch (error) {
      console.warn("Keeping local narration recovery entry",error);
      useStorytellerStore.getState().recordArchive(scope,pageKey,page,true);
      return;
    }
    const current = useStorytellerStore.getState();
    if (page && current.getCachedPage(scope,pageKey) !== page) return;
    if (compact?.promptPreview?.imageGroup || current.archiveRecovery?.[key] !== undefined)
      current.recordArchive(scope,pageKey,compact ?? null,false);
  });
}

export const useStorytellerStore = create<StorytellerState>()(
  withPersist<StorytellerState>(
    "storyteller",
    (set, get) => ({
      cacheVersion: 1,
      recordArchive: (scope,id,page,failed) => set(state=>{
        const key = JSON.stringify([scope,id]);
        const recovery = {...state.archiveRecovery};
        if (failed) recovery[key] = page;
        else delete recovery[key];
        const archived = failed || !page ? {} : {cachedPagesByBook:{
          ...state.cachedPagesByBook,[scope]:{...state.cachedPagesByBook[scope],[id]:page}
        }};
        return {...archived,archiveRecovery:failed || key in (state.archiveRecovery ?? {}) ? recovery : state.archiveRecovery};
      }),
      clearNarrationCache: (bookId, pageKey) => set(state => {
        const pages = { ...state.cachedPagesByBook };
        const memories = { ...state.memoriesByBook };
        const prefix = "[" + JSON.stringify(bookId) + ",";
        for (const scope of new Set([...Object.keys(pages), ...Object.keys(memories)])) {
          if (scope !== bookId && !scope.startsWith(prefix)) continue;
          if (!pageKey || memories[scope]?.lastPageKey === pageKey) delete memories[scope];
          for (const id of Object.keys(pages[scope] ?? {})) {
            if (!pageKey || id === pageKey) writePage(scope,id,null);
          }
          if (!pageKey) delete pages[scope];
          else if (pages[scope]?.[pageKey]) {
            pages[scope] = { ...pages[scope] };
            delete pages[scope][pageKey];
          }
        }
        debouncedSave("storyteller-memory",memories);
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
        debouncedSave("storyteller-memory",get().memoriesByBook);
        return next;
      },

      clearBookMemory: (bookId) =>
        set((state) => {
          const rest = { ...state.memoriesByBook };
          delete rest[bookId];
          debouncedSave("storyteller-memory",rest);
          return { memoriesByBook: rest };
        }),

      getCachedPage: (bookId, pageKey) => {
        if (!bookId || !pageKey) return null;
        return get().cachedPagesByBook[bookId]?.[pageKey] ?? null;
      },

      saveCachedPage: (bookId, page) => {
        if (!bookId || !page.pageKey) return;
        writePage(bookId,page.pageKey,page);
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
          writePage(bookId,pageKey,null);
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
          for (const id of Object.keys(rest[bookId] ?? {})) writePage(bookId,id,null);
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
    {restore,snapshot},
  ),
);
