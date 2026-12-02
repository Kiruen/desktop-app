import { useLibraryStore } from "@/stores/library-store";
import { open } from "@tauri-apps/plugin-dialog";
import type { TFunction } from "i18next";
import { Loader2, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

export async function importPdfFiles(paths: string[], t: TFunction) {
  const pdfPaths = paths.filter((path) => /\.pdf$/i.test(path));
  if (pdfPaths.length === 0) return;

  try {
    const result = await useLibraryStore.getState().importBooks(pdfPaths);
    const message = t("library.importResultSummary", {
      imported: result.imported.length,
      skipped: result.skippedDuplicates.length,
      failed: result.failures.length,
    });
    if (result.failures.length > 0) toast.error(message);
    else toast.success(message);
  } catch {
    toast.error(t("home.importPdfFailed"));
  }
}

export function ImportPdfButton({ className }: { className: string }) {
  const { t } = useTranslation();
  const isImporting = useLibraryStore((state) => state.isImporting);

  const handleImport = async () => {
    try {
      const selected = await open({
        multiple: true,
        filters: [{ name: "PDF", extensions: ["pdf", "PDF"] }],
      });
      if (selected) await importPdfFiles(Array.isArray(selected) ? selected : [selected], t);
    } catch {
      toast.error(t("home.importPdfFailed"));
    }
  };

  return (
    <button
      id="tour-add-book"
      type="button"
      className={className}
      disabled={isImporting}
      onClick={() => void handleImport()}
    >
      {isImporting ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
      {isImporting ? t("library.importing") : t("home.importPdf")}
    </button>
  );
}
