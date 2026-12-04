import { create } from "zustand";
import { persist } from "zustand/middleware";

export interface PlaybackObservation {
  id: string;
  book: string;
  page: string;
  started: number;
  sourceMs?: number;
  queuedMs?: number;
  firstTextMs?: number;
  firstSentenceMs?: number;
  firstAudioMs?: number;
  endedMs?: number;
  cacheHit?: boolean;
  sentence?: number;
  error?: string;
}

interface History {
  entries: PlaybackObservation[];
  start: (book: string) => string;
  record: (id: string, changes: Partial<PlaybackObservation>) => void;
}

// Keep operational measurements small. Page images and spoken text live in the book cache.
export const usePlaybackHistory = create<History>()(persist((set) => ({
  entries: [],
  start: (book) => {
    const id = crypto.randomUUID();
    set(state => ({ entries: [{id, book, page: "", started: Date.now()}, ...state.entries].slice(0, 40) }));
    return id;
  },
  record: (id, changes) => set(state => ({
    entries: state.entries.map(entry => entry.id === id ? {...entry, ...changes} : entry),
  })),
}), { name: "reader-playback-history", partialize: state => ({entries: state.entries}) }));
