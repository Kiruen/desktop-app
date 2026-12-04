import type { HighlightColor } from "@app/core/types";
import { HIGHLIGHT_COLORS, HIGHLIGHT_COLOR_HEX } from "@app/core/types";
import { cn } from "@app/core/utils";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  BookOpenText,
  Underline, Strikethrough,
  Check,
  Copy,
  Headphones,
  Highlighter,
  Languages,
  NotebookPen,
  Sparkles,
  Trash2,
} from "lucide-react";
/**
 * SelectionPopover — popover on text selection with highlight colors
 */
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

interface SelectionPopoverProps {
  position: { x: number; y: number };
  selectedText: string;
  annotated?: boolean; // true if this is an existing annotation
  currentColor?: HighlightColor; // current highlight color (for existing annotations)
  defaultColor?: HighlightColor;
  isPdf?: boolean;
  onMarkup: (kind: "underline" | "strike") => void;
  onHighlight: (color: HighlightColor) => void;
  onRemoveHighlight: () => void;
  onNote: () => void;
  onCopy: () => void;
  onTranslate: () => void;
  onAskAI: () => void;
  onSpeak: () => void;
  onStorytell: () => void;
  onClose: () => void;
}

const POPOVER_MARGIN = 8;

export function SelectionPopover({
  position,
  selectedText: _selectedText,
  annotated = false,
  currentColor,
  defaultColor = "yellow",
  isPdf = false,
  onHighlight, onMarkup,
  onRemoveHighlight,
  onNote,
  onCopy,
  onTranslate,
  onAskAI,
  onSpeak,
  onStorytell,
  onClose,
}: SelectionPopoverProps) {
  const { t } = useTranslation();
  const [showColors, setShowColors] = useState(true);
  const [selectedColor, setSelectedColor] = useState<HighlightColor>(currentColor || defaultColor);
  const overlayRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [clampedPosition, setClampedPosition] = useState(position);

  const handleHighlightClick = () => {

    if (annotated) {
      setShowColors(!showColors);
      return;
    }

    if (showColors) {
      onHighlight(selectedColor);
    } else {
      setShowColors(true);
    }
  };

  const handleColorSelect = (color: HighlightColor) => {
    setSelectedColor(color);
    onHighlight(color);
  };

  const buttons = [
    {
      icon: Highlighter,
      label: t("reader.highlight"),
      onClick: handleHighlightClick,
      isHighlight: true,

    },
    { icon: NotebookPen, label: t("reader.note"), onClick: onNote },
    ...(isPdf ? [
      { icon: Underline, label: t("reader.underline"), onClick: () => onMarkup("underline") },
      { icon: Strikethrough, label: t("reader.strike"), onClick: () => onMarkup("strike") },
    ] : []),
    { icon: Copy, label: t("common.copy"), onClick: onCopy },
    { icon: Languages, label: t("reader.translate"), onClick: onTranslate },
    { icon: Sparkles, label: t("reader.askAI"), onClick: onAskAI },
    { icon: Headphones, label: t("tts.speakSelection"), onClick: onSpeak },
    { icon: BookOpenText, label: t("reader.storyFromSelection", "Start storytelling here"), onClick: onStorytell },
    ...(annotated
      ? [
          {
            icon: Trash2,
            label: t("notebook.deleteHighlight"),
            onClick: onRemoveHighlight,
            isDestructive: true,
          },
        ]
      : []),
  ];

  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    const popover = popoverRef.current;
    if (!overlay || !popover) {
      setClampedPosition(position);
      return;
    }

    const maxX = Math.max(
      POPOVER_MARGIN,
      overlay.clientWidth - popover.offsetWidth - POPOVER_MARGIN,
    );
    const maxY = Math.max(
      POPOVER_MARGIN,
      overlay.clientHeight - popover.offsetHeight - POPOVER_MARGIN,
    );
    const nextPosition = {
      x: Math.min(Math.max(position.x, POPOVER_MARGIN), maxX),
      y: Math.min(Math.max(position.y, POPOVER_MARGIN), maxY),
    };

    setClampedPosition((current) =>
      current.x === nextPosition.x && current.y === nextPosition.y ? current : nextPosition,
    );
  });

  return (
    <TooltipProvider delayDuration={300}>
    <div ref={overlayRef} className="absolute inset-0 z-50">
      <button
        type="button"
        aria-label={t("common.close")}
        title={t("common.close")}
        className="absolute inset-0 cursor-default"
        onClick={onClose}
      />
      <div
        ref={popoverRef}
        data-selection-popover=""
        className="absolute z-10 flex flex-col items-center gap-1"
        style={{ left: clampedPosition.x, top: clampedPosition.y }}
      >
        {/* Color picker row */}
        {showColors && (
          <div className="flex items-center gap-1 rounded-lg border border-border bg-background p-1.5 shadow-lg">
            {HIGHLIGHT_COLORS.map((color) => (
              <Tooltip key={color}>
              <TooltipTrigger asChild>
              <button
                type="button"
                className={cn(
                  "flex h-6 w-6 items-center justify-center rounded-full transition-transform hover:scale-110",
                )}
                style={{ backgroundColor: HIGHLIGHT_COLOR_HEX[color] }}
                aria-label={t(`highlights.${color}`)}
                onClick={() => handleColorSelect(color)}
              >
                {selectedColor === color && (
                  <Check className="h-3.5 w-3.5 text-white drop-shadow-md" />
                )}
              </button>
              </TooltipTrigger>
              <TooltipContent>{t(`highlights.${color}`)}</TooltipContent>
              </Tooltip>
            ))}
          </div>
        )}

        <div className="flex items-center gap-0.5 rounded-lg border border-border bg-background p-1 shadow-lg">
          {buttons.map((btn) => (
            <Tooltip key={btn.label}>
            <TooltipTrigger asChild>
            <button
              type="button"
              className={cn(
                "flex h-8 w-8 items-center justify-center rounded-md transition-colors",
                "hover:bg-muted",
                btn.isHighlight && showColors && "bg-muted",
                btn.isDestructive &&
                  "text-muted-foreground hover:bg-destructive/10 hover:text-destructive",
              )}
              aria-label={btn.label}
              onClick={btn.onClick}
            >
              <btn.icon className="h-4 w-4" />
            </button>
            </TooltipTrigger>
            <TooltipContent>{btn.label}</TooltipContent>
            </Tooltip>
          ))}
        </div>
      </div>
    </div>
    </TooltipProvider>
  );
}
