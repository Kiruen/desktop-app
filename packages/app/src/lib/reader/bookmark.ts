import { generateId } from "@app/core/utils";
import { useAnnotationStore } from "@/stores/annotation-store";
import { useReaderStore } from "@/stores/reader-store";
import { toast } from "sonner";
import i18n from "i18next";

export function toggleReaderBookmark(tabId: string, snippet?: string) {
  const tab = useReaderStore.getState().tabs[tabId];
  if (!tab?.currentCfi || !tab.bookId) return;
  const store = useAnnotationStore.getState();
  const existing = store.bookmarks.find(item => item.bookId === tab.bookId && item.cfi === tab.currentCfi);
  if (existing) {
    store.removeBookmark(existing.id);
    toast.success(i18n.t("bookmarks.removed"));
  } else {
    store.addBookmark({ id: generateId(), bookId: tab.bookId, cfi: tab.currentCfi,
      label: snippet?.slice(0, 80) || undefined, chapterTitle: tab.chapterTitle || undefined, createdAt: Date.now() });
    toast.success(i18n.t("bookmarks.added"));
  }
}
