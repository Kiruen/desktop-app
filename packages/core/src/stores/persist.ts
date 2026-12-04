/**
 * Persist utility — 500ms debounced FS persistence + flushAllWrites
 * Uses IPlatformService for platform-agnostic file I/O.
 */
import type { StateCreator, StoreApi } from "zustand";
import { getPlatformService, waitForPlatformService } from "../services/platform";

const DEBOUNCE_MS = 500;
const STORE_DIR = "app-store";
const pendingWrites = new Map<string, ReturnType<typeof setTimeout>>();
const writePromises = new Map<string, Promise<void>>();
const pendingData = new Map<string, unknown>();
const backgroundWrites = new Set<Promise<void>>();
export function trackStorageWrite(write: Promise<void>) {
  backgroundWrites.add(write);
  void write.finally(() => backgroundWrites.delete(write)).catch(() => {});
}

/** Save state to FS with debounce */
export function debouncedSave(key: string, data: unknown): void {
  const existing = pendingWrites.get(key);
  if (existing) clearTimeout(existing);

  pendingData.set(key, data);

  const timer = setTimeout(() => {
    pendingWrites.delete(key);
    startWrite(key);
  }, DEBOUNCE_MS);
  pendingWrites.set(key, timer);
}

// Keep at most one serialized snapshot in flight per store. New changes
// replace the pending snapshot, including while a slow file write is running.
function startWrite(key: string) {
  if (writePromises.has(key) || !pendingData.has(key)) return;
  const data = pendingData.get(key);
  pendingData.delete(key);
  const write = writeToFS(key, data).finally(() => {
    writePromises.delete(key);
    if (!pendingWrites.has(key)) startWrite(key);
  });
  writePromises.set(key, write);
}

/** Write data to app data directory via IPlatformService */
async function writeToFS(key: string, data: unknown): Promise<void> {
  try {
    const platform = getPlatformService();
    const appData = await platform.getAppDataDir();
    const dir = await platform.joinPath(appData, STORE_DIR);
    try {
      await platform.mkdir(dir);
    } catch {
      // directory may already exist
    }
    const filePath = await platform.joinPath(dir, `${key}.json`);
    await platform.writeTextFile(filePath, JSON.stringify(data));
  } catch (err) {
    console.error(`Failed to persist ${key}:`, err);
  }
}

/** Load state from app data directory via IPlatformService */
export async function loadFromFS<T>(key: string): Promise<T | null> {
  try {
    const platform = await waitForPlatformService();
    const appData = await platform.getAppDataDir();
    const filePath = await platform.joinPath(appData, STORE_DIR, `${key}.json`);
    const text = await platform.readTextFile(filePath);
    return JSON.parse(text) as T;
  } catch {
    // File doesn't exist yet or parse error
    return null;
  }
}

/** Flush all pending writes — call before window close */
export async function flushAllWrites(): Promise<void> {
  while (pendingData.size || writePromises.size || backgroundWrites.size) {
    for (const [key, timer] of pendingWrites) {
      clearTimeout(timer);
      pendingWrites.delete(key);
    }
    for (const key of pendingData.keys()) startWrite(key);
    await Promise.allSettled([...writePromises.values(),...backgroundWrites]);
  }
}

/** Create a persisted store middleware */
export function withPersist<T extends object>(
  key: string,
  creator: StateCreator<T>,
  /** Keys to always reset to these values after hydration (transient state that should not be restored) */
  resetAfterHydrate?: Partial<T>,
  migrate?: (persisted: T) => T,
  archive?: {
    restore: (persisted: Partial<T>) => Promise<Partial<T>>;
    snapshot: (state: T) => unknown;
  },
): StateCreator<T> {
  return (set, get, api) => {
    let lastSnapshot: unknown;
    const wrappedSet = ((partial: unknown, replace?: boolean) => {
      if (replace) {
        (set as (state: T, replace: true) => void)(partial as T, true);
      } else {
        (set as (partial: T | Partial<T> | ((state: T) => T | Partial<T>)) => void)(
          partial as T | Partial<T> | ((state: T) => T | Partial<T>),
        );
      }
      const next = (api as StoreApi<T>).getState();
      if (!archive) debouncedSave(key,next);
      else if ((next as {_hasHydrated?:boolean})._hasHydrated) {
        const selected = archive.snapshot(next);
        if (lastSnapshot !== selected) {
          lastSnapshot = selected;
          debouncedSave(key, selected);
        }
      }
    }) as typeof set;
    const state = creator(wrappedSet, get, api);
    // Load persisted state on creation
    loadFromFS<T>(key).then(async (persisted) => {
      if (archive) {
        const initial = persisted && migrate ? migrate(persisted) : persisted;
        const restored = await archive.restore(initial ?? {});
        set({ ...restored,...(resetAfterHydrate ?? {}), _hasHydrated:true } as unknown as Partial<T>);
        lastSnapshot = archive.snapshot(get());
        // The archive commits before an old settings file can be compacted.
        if (persisted) debouncedSave(key,lastSnapshot);
        return;
      }
      if (persisted) {
        const migrated = migrate ? migrate(persisted) : persisted;
        set({ ...migrated, ...(resetAfterHydrate ?? {}), _hasHydrated: true } as unknown as Partial<T>);
      } else {
        set({ ...(resetAfterHydrate ?? {}), _hasHydrated: true } as unknown as Partial<T>);
      }
    });
    return state;
  };
}
