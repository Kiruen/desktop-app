/**
 * Desktop sync store — re-exports the shared sync store from core.
 * The DesktopSyncAdapter must be registered via setSyncAdapter() at app startup.
 */
export { useSyncStore } from "@app/core/stores";
export type { SyncState } from "@app/core/stores";
