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
  const saved = overrides[id] ?? pdfCommands.find(c => c[0] === id)![3];
  return saved.map(key => key === "," || key.endsWith("+,") ? key.slice(0, -1) + "Comma" : key);
}
export function shortcutOwner(chord: string, overrides: Overrides) {
  return pdfCommands.find(c => keysFor(c[0], overrides).includes(chord));
}
export function shortcutChord(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">) {
  const { key } = event;
  if (["Control", "Shift", "Alt", "Meta", "Dead", "Unidentified", "Process"].includes(key)) return "";
  const name = key === " " ? "Space" : key === "+" ? "Plus" : key === "," ? "Comma" : key.length === 1 ? key.toUpperCase() : key;
  return [event.ctrlKey || event.metaKey ? "Ctrl" : "", event.altKey ? "Alt" : "", event.shiftKey ? "Shift" : "", name].filter(Boolean).join("+");
}

// Keep a short binding available when a longer one starts with the same keys.
export const sequenceTimeout = 900;
export function createShortcutSequence(dispatch: (id: CommandId) => void) {
  let prefix = "";
  let pending: CommandId | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  function cancel() {
    clearTimeout(timeout);
    prefix = "";
    pending = undefined;
  }
  function finish() {
    const id = pending;
    cancel();
    if (id) dispatch(id);
  }
  function match(path: string, overrides: Overrides) {
    const exact = shortcutOwner(path, overrides);
    const longer = pdfCommands.some(c => keysFor(c[0], overrides).some(k => k.startsWith(path + ",")));
    if (!exact && !longer) return false;
    clearTimeout(timeout);
    if (exact) pending = exact[0];
    if (longer) {
      prefix = path;
      timeout = setTimeout(finish, sequenceTimeout);
    } else {
      finish();
    }
    return true;
  }
  return {
    cancel,
    press(chord: string, overrides: Overrides, repeat: boolean) {
      if (!chord) return false;
      if (repeat) {
        // Keep a held key from advancing or completing a pending sequence.
        if (prefix) return true;
        const exact = shortcutOwner(chord, overrides);
        if (exact && ["prev", "next", "zoomIn", "zoomOut"].includes(exact[0]) &&
            !pdfCommands.some(c => keysFor(c[0], overrides).some(k => k.startsWith(chord + ",")))) {
          dispatch(exact[0]);
          return true;
        }
        return Boolean(exact || pdfCommands.some(c => keysFor(c[0], overrides).some(k => k.startsWith(chord + ","))));
      }
      if (prefix) {
        if (match(prefix + "," + chord, overrides)) return true;
        finish();
      }
      return match(chord, overrides);
    },
  };
}
