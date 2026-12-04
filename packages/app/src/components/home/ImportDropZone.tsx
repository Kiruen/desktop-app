import { BookImportActions } from "@/components/home/DesktopImportActions";
import { FileText } from "lucide-react";
import { useTranslation } from "react-i18next";

export function ImportDropZone({ isDragOver }: { isDragOver: boolean }) {
  const { t } = useTranslation();

  return (
    <div className="flex h-full items-center justify-center p-8">
      <div
        className={
          "flex w-full max-w-md flex-col items-center rounded-2xl border-2 border-dashed p-8 text-center transition-colors " +
          (isDragOver ? "border-primary bg-primary/5" : "border-border bg-muted/30")
        }
      >
        <FileText aria-hidden="true" className="mb-5 size-12 text-muted-foreground" />
        <p className="mb-4 text-sm text-muted-foreground">{t("home.dropToUpload")}</p>
        <BookImportActions className="flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90" />
      </div>
    </div>
  );
}
