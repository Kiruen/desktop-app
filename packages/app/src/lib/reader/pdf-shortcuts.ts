import { create } from "zustand";
import { persist } from "zustand/middleware";

export const pdfCommands = [
  ["prev", "上一页", "Previous page", ["ArrowLeft", "ArrowUp", "PageUp", "Shift+Space", "["]],
  ["next", "下一页", "Next page", ["ArrowRight", "ArrowDown", "PageDown", "Space", "]"]],
  ["first", "首页", "First page", ["Home"]], ["last", "末页", "Last page", ["End"]],
  ["jump", "跳到页码", "Go to page", ["Ctrl+G"]], ["search", "搜索文档", "Search document", ["Ctrl+F"]],
  ["outline", "目录与书签", "Outline and bookmarks", ["Ctrl+T"]],
  ["bookmark", "切换书签", "Toggle bookmark", ["Ctrl+Shift+B"]],
  ["zoomIn", "放大", "Zoom in", ["Ctrl+=", "Ctrl+Shift+Plus"]],
  ["zoomOut", "缩小", "Zoom out", ["Ctrl+-"]], ["actual", "实际大小", "Actual size", ["Ctrl+0"]],
  ["highlight", "高亮", "Highlight", ["H"]], ["underline", "下划线", "Underline", ["U"]],
  ["strike", "删除线", "Strikeout", []], ["note", "便笺", "Sticky note", ["N"]],
  ["ink", "手绘", "Pen", []], ["box", "矩形框", "Rectangle", []], ["ellipse", "椭圆", "Ellipse", []],
  ["line", "直线", "Line", []], ["tools", "PDF 工具", "PDF tools", []],
] as const;
export type CommandId = typeof pdfCommands[number][0];
type Overrides = Partial<Record<CommandId, string[]>>;
export const usePdfShortcuts = create<{ overrides: Overrides; set: (id: CommandId, keys?: string[]) => void }>()(
  persist(set => ({
    overrides: {},
    set: (id, keys) => set(state => {
      const overrides = { ...state.overrides };
      if (keys) overrides[id] = keys;
      else delete overrides[id];
      return { overrides };
    }),
  }), { name: "pdf-shortcuts-v1" }),
);
export function keysFor(id: CommandId, overrides: Overrides): readonly string[] {
  return overrides[id] ?? pdfCommands.find(c => c[0] === id)![3];
}
export function shortcutOwner(chord: string, overrides: Overrides) {
  return pdfCommands.find(c => keysFor(c[0], overrides).includes(chord));
}
export function shortcutChord(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">) {
  const { key } = event;
  if (["Control", "Shift", "Alt", "Meta", "Dead", "Unidentified", "Process"].includes(key)) return "";
  const name = key === " " ? "Space" : key === "+" ? "Plus" : key.length === 1 ? key.toUpperCase() : key;
  return [event.ctrlKey || event.metaKey ? "Ctrl" : "", event.altKey ? "Alt" : "", event.shiftKey ? "Shift" : "", name].filter(Boolean).join("+");
}
