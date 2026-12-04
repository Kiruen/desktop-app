import { ebookExtensions, isEbook } from "@/lib/reader/ebook-formats";
import { useLibraryStore } from "@/stores/library-store";
import { appCacheDir, join } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import { mkdir, readDir, remove, writeFile } from "@tauri-apps/plugin-fs";
import type { TFunction } from "i18next";
import { FolderOpen, Loader2, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

export async function importBookFiles(paths: string[], t: TFunction) {
  const supported = [...new Set(paths.filter(isEbook))];
  if (!supported.length) {
    toast.info(t("home.noImportableBooks"));
    return;
  }
  try {
    const result = await useLibraryStore.getState().importBooks(supported);
    const summary = t("library.importResultSummary", {
      imported: result.imported.length, skipped: result.skippedDuplicates.length, failed: result.failures.length,
    });
    if (result.failures.length) toast.error(summary, { description: result.failures.map(f => f.name).join(", ") });
    else toast.success(summary);
  } catch (error) {
    toast.error(t("home.importBooksFailed"), { description: String(error) });
  }
}

// Browser-selected Android documents can be content URIs without usable file
// names or OS paths. Stage each file in app cache for the normal import pipeline.
async function importSelectedFiles(files: File[], directory: boolean, t: TFunction) {
  const books = files.filter(file => isEbook(file.name) &&
    (!directory || file.webkitRelativePath.split("/").length === 2));
  if (!books.length) return importBookFiles([], t);
  const root = await join(await appCacheDir(), "book-import", crypto.randomUUID());
  await mkdir(root, { recursive: true });
  try {
    const paths = [];
    for (const [index, file] of books.entries()) {
      const dir = await join(root, String(index));
      await mkdir(dir);
      const path = await join(dir, file.name.replace(/[/\\]/g, "_"));
      const chunkSize = 1024 * 1024;
      for (let offset = 0; offset < Math.max(file.size, 1); offset += chunkSize) {
        const bytes = new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer());
        await writeFile(path, bytes, { append: offset > 0 });
      }
      paths.push(path);
    }
    await importBookFiles(paths, t);
  } finally {
    await remove(root, { recursive: true });
  }
}

export function BookImportActions({ className }: { className: string }) {
  const { t } = useTranslation();
  const importing = useLibraryStore(state => state.isImporting);
  const [preparing, setPreparing] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  const busy = importing || preparing;

  async function run(work: () => Promise<void>) {
    setPreparing(true);
    try { await work(); }
    catch (error) { toast.error(t("home.importBooksFailed"), { description: String(error) }); }
    finally { setPreparing(false); }
  }

  function choose(directory: boolean) {
    if (mobile) {
      (directory ? folderInput : fileInput).current?.click();
      return;
    }
    void run(async () => {
      if (!directory) {
        const selected = await open({ multiple: true, filters: [{ name: t("home.importBooks"), extensions: ebookExtensions }] });
        if (selected?.length) await importBookFiles(selected, t);
        return;
      }
      const folder = await open({ directory: true });
      if (!folder) return;
      const entries = await readDir(folder);
      const books = entries.filter(entry => entry.isFile && !entry.isSymlink && isEbook(entry.name));
      await importBookFiles(await Promise.all(books.map(entry => join(folder, entry.name))), t);
    });
  }

  function picked(input: HTMLInputElement, directory: boolean) {
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (files.length) void run(() => importSelectedFiles(files, directory, t));
  }

  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      {mobile && <>
        <input hidden ref={fileInput} type="file" multiple accept={ebookExtensions.map(ext => "." + ext).join(",")} onChange={e => picked(e.currentTarget, false)} />
        <input hidden ref={node => { folderInput.current = node; node?.setAttribute("webkitdirectory", ""); }} type="file" multiple onChange={e => picked(e.currentTarget, true)} />
      </>}
      <button id="tour-add-book" type="button" className={className} disabled={busy} onClick={() => choose(false)}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
        {busy ? t("library.importing") : t("home.importBooks")}
      </button>
      <button type="button" className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm hover:bg-muted" disabled={busy} onClick={() => choose(true)} title={t("home.importFolderHint")}>
        <FolderOpen className="size-4" />{t("home.importFolder")}
      </button>
    </div>
  );
}
