import { useState } from "react";
import { useTranslation } from "react-i18next";
import { keysFor, pdfCommands, shortcutChord, shortcutOwner, usePdfShortcuts, type CommandId } from "@/lib/reader/pdf-shortcuts";

export function ShortcutSettings() {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const { overrides, set } = usePdfShortcuts();
  const [query, setQuery] = useState("");
  const [recording, record] = useState<CommandId | null>(null);
  const [message, report] = useState("");
  const title = (c: typeof pdfCommands[number]) => c[zh ? 1 : 2];
  const rows = pdfCommands.filter(c => [c[1], c[2], ...keysFor(c[0], overrides)].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="reader-preferences" aria-label={zh ? "PDF 快捷键" : "PDF shortcuts"}>
    <h2 className="font-semibold">{zh ? "PDF 快捷键" : "PDF shortcuts"}</h2>
    <input className="w-full rounded border bg-background px-2 py-1" aria-label={zh ? "查找命令或按键" : "Find command or key"} placeholder={zh ? "查找命令或按键" : "Find command or key"} value={query} onChange={e => setQuery(e.target.value)} />
    <p role="status" className="text-sm text-muted-foreground">{message}</p>
    {rows.map(c => {
      const id = c[0], keys = keysFor(id, overrides);
      return <div key={id} data-shortcut={id} className="flex flex-wrap items-center gap-2 border-b pb-2 text-sm">
        <span className="mr-auto font-medium">{title(c)}</span>
        {keys.map(k => <button key={k} className="rounded bg-muted px-2 py-1" aria-label={(zh ? "移除 " : "Remove ") + k} onClick={() => {set(id, keys.filter(item => item !== k)); report("");}}>{k} ×</button>)}
        <button className="rounded border px-2 py-1" onBlur={() => record(null)} onClick={() => {record(id); report("");}}
          onKeyDown={e => {
            if (recording !== id || e.nativeEvent.isComposing) return;
            e.preventDefault(); e.stopPropagation();
            if (e.key === "Escape") {record(null); return;}
            const k = shortcutChord(e);
            if (!k) return;
            const used = shortcutOwner(k, overrides);
            if (used) { report(k + (zh ? " 已分配给 " : " is assigned to ") + title(used)); return; }
            if (["Tab", "Shift+Tab", "F11", "Alt+F4", "Ctrl+P", "Ctrl+C", "Ctrl+V", "Ctrl+X", "Ctrl+A", "Ctrl+K"].includes(k)) {
              report(zh ? "此按键用于系统或应用操作" : "Reserved for system or application actions"); return;
            }
            set(id, [...keys, k]); record(null); report(title(c) + " · " + k);
          }}>{recording === id ? (zh ? "请按快捷键" : "Press keys") : (zh ? "添加按键" : "Add shortcut")}</button>
        {overrides[id] && <button onClick={() => {
          const owner = c[3].map(k => shortcutOwner(k, overrides)).find(other => other && other[0] !== id);
          if (owner) report((zh ? "默认按键已分配给 " : "Default key is assigned to ") + title(owner));
          else {set(id); report("");}
        }}>{zh ? "恢复默认" : "Reset"}</button>}
      </div>;
    })}
  </section>;
}
