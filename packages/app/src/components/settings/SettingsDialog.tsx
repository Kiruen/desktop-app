import { ShortcutSettings } from "./ShortcutSettings";
import {AgentSettings} from "./AgentSettings";
import {OcrSettings} from "./OcrSettings";
/**
 * SettingsDialog — main settings modal using shadcn Dialog
 */
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { type SettingsTab, useAppStore } from "@/stores/app-store";
import { cn } from "@app/core/utils";
import { useTranslation } from "react-i18next";
import { AISettings } from "./AISettings";
import { FontSettings } from "./FontSettings";
import { GeneralSettings } from "./GeneralSettings";
import { ReadSettingsPanel } from "./ReadSettings";
import { TTSSettings } from "./TTSSettings";
import { TranslationSettings } from "./TranslationSettings";
import { VectorModelSettings } from "./VectorModelSettings";

interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
}

const TAB_IDS = [
  "general",
  "reading",
  "shortcuts",
  "fonts",
  "ai",
  "agent",
  "ocr",
  "vectorModel",
  "tts",
  "translation",
] as const satisfies readonly SettingsTab[];
const TAB_KEYS: Record<(typeof TAB_IDS)[number], string> = {
  general: "settings.general",
  reading: "settings.reading",
  shortcuts: "reader.shortcuts",
  fonts: "settings.fonts",
  agent:"Agent", ocr:"OCR",
  ai: "settings.ai",
  vectorModel: "settings.vectorModel",
  tts: "settings.tts",
  translation: "settings.translationTab",
};

export function SettingsDialog({ open, onClose }: SettingsDialogProps) {
  const { t } = useTranslation();
  const requestedTab = useAppStore((s) => s.settingsTab);
  const settingsTab = TAB_IDS.find((tab) => tab === requestedTab) ?? "general";
  const setShowSettings = useAppStore((s) => s.setShowSettings);
  const setActiveTab = (tab: SettingsTab) => {
    setShowSettings(true, tab);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="settings-dialog flex min-h-[80vh] max-h-[80vh] w-[min(960px,96vw)] max-w-[96vw] flex-col overflow-hidden p-0">
        {/* Header */}
        <div className="flex-shrink-0 border-b border-border px-4 py-3.5">
          <DialogTitle className="text-base font-semibold">{t("settings.title")}</DialogTitle>
          <p className="mt-0.5 text-xs text-muted-foreground/60">{t("settings.realtimeHint")}</p>
        </div>

        <div className="settings-layout flex min-h-0 flex-1">
          {/* Sidebar */}
          <div className="settings-sections w-28 sm:w-40 md:w-48 flex-shrink-0 overflow-y-auto border-r border-border p-2.5">
            <nav className="space-y-0.5">
              {TAB_IDS.map((id) => (
                <button
                  key={id}
                  aria-pressed={settingsTab === id}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors",
                    settingsTab === id
                      ? "bg-muted/80 font-medium text-foreground"
                      : "text-muted-foreground hover:bg-muted/50",
                  )}
                  onClick={() => setActiveTab(id)}
                >
                  <span>{t(TAB_KEYS[id])}</span>
                </button>
              ))}
            </nav>
          </div>

          {/* Content */}
          <div className="min-w-0 flex-1 overflow-y-auto">
            {settingsTab === "general" && <GeneralSettings />}
            {settingsTab === "reading" && <ReadSettingsPanel />}
            {settingsTab === "shortcuts" && <ShortcutSettings />}
            {settingsTab === "fonts" && <FontSettings />}
            {settingsTab === "agent" && <AgentSettings />}{settingsTab === "ocr" && <OcrSettings />}{settingsTab === "ai" && <AISettings />}
            {settingsTab === "vectorModel" && <VectorModelSettings />}
            {settingsTab === "tts" && <TTSSettings />}
            {settingsTab === "translation" && <TranslationSettings />}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
