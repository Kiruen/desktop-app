import {ReaderAgent} from "./ReaderAgent";
import { KnowledgeNotes } from "./KnowledgeNotes";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, PencilRuler, X } from "lucide-react";
import { save } from "@tauri-apps/plugin-dialog";
import { readFile, writeFile } from "@tauri-apps/plugin-fs";
import { resolveDesktopDataPath } from "@/lib/storage/desktop-library-root";
import { Button } from "@/components/ui/button";
import { editPdf, parsePageOrder, type MarkKind, type PdfMark } from "@/lib/reader/pdf-edits";
import type { FoliateViewerHandle } from "./FoliateViewer";
import { PdfPageMarks } from "./PdfPageMarks";

const tools = [
  ["highlight", "高亮", "Highlight"],
  ["underline", "下划线", "Underline"],
  ["strike", "删除线", "Strikeout"],
  ["box", "矩形框", "Rectangle"],
  ["ink", "手绘", "Pen"],
  ["ellipse","椭圆","Ellipse"],
  ["line","直线","Line"],
  ["note", "便笺", "Sticky note"],
] as const;
export function PdfTools({
  viewer,
  bookId,
  path,
  page,
  total,
  zoom,
  changeZoom,
  toggleOutline,
  toggleSearch,
  spread,
}: {
  viewer: React.RefObject<FoliateViewerHandle | null>;
  bookId: string;
  path: string;
  page: number;
  toggleOutline: () => void;
  toggleSearch: () => void;
  spread: boolean;
  total: number;
  zoom: number;
  changeZoom: (zoom: number) => void;
}) {
  const { i18n } = useTranslation();
  const label = (zh: string, en: string) => (i18n.language.startsWith("zh") ? zh : en);
  const key = "pdf-annotations-v1:" + bookId;
  const [marks, setMarks] = useState<PdfMark[]>(() => {
    try {
      const saved=JSON.parse(localStorage.getItem(key) ?? "[]");
        return Array.isArray(saved) ? saved.filter(m=>m && tools.some(([id])=>id===m.kind) && Array.isArray(m.points) && m.points.length>0 && m.points.every((p:unknown)=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite))) : [];
    } catch {
      return [];
    }
  });
  const undo = useRef<PdfMark[][]>([]),
    redo = useRef<PdfMark[][]>([]);
  const [open, setOpen] = useState(false),
    [tool, setTool] = useState<MarkKind | null>(null);
  const [query, setQuery] = useState("");
  const [pinned, setPinned] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("pdf-quick-tools") ?? "[]");
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  });
  function pin(id: string) {
    const next = pinned.includes(id) ? pinned.filter((item) => item !== id) : [...pinned, id];
    setPinned(next);
    localStorage.setItem("pdf-quick-tools", JSON.stringify(next));
  }
  const [color, setColor] = useState("#edaf31"),
    [selected, setSelected] = useState("");
  const [entry, setEntry] = useState(String(page)),
    [order, setOrder] = useState(""),
    [rotation, setRotation] = useState(0);
  const [title, setTitle] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const [docs, setDocs] = useState<Array<{ index: number; doc: Document }>>([]);
  const dock = useRef<HTMLDivElement>(null);
  const visit = useRef({ pages: [] as number[], index: -1, target: 0 });
  const runtime = useRef({ zoom, page, total, changeZoom });
  runtime.current = { zoom, page, total, changeZoom };
  const go = useCallback(
    (n: number) => {
      if (Number.isInteger(n) && n >= 1 && n <= runtime.current.total)
        void viewer.current?.goToIndex(n - 1);
    },
    [viewer],
  );
  useEffect(() => {
    setEntry(page > 0 ? String(page) : "");
    if (!page) return;
    const h = visit.current;
    if (h.target === page) h.target = 0;
    else if (h.pages[h.index] !== page) {
      h.pages = h.pages.slice(0, h.index + 1);
      h.pages.push(page);
      h.index = h.pages.length - 1;
    }
    let timer:ReturnType<typeof setTimeout>;
    const refresh = () => {
      const next=viewer.current?.getPageDocuments()??[];
      setDocs(prev=>prev.length===next.length && prev.every((v,i)=>v.doc===next[i].doc && v.index===next[i].index)?prev:next);
      if(!next.some(v=>v.index===page-1))timer=setTimeout(refresh,300);
    };
    refresh();
    return ()=>clearTimeout(timer);
  }, [viewer, page, total, zoom, spread, open]);
  useEffect(() => {
    const wheel = (event: WheelEvent) => {
      if (
        !event.ctrlKey ||
        !event.deltaY ||
        !dock.current?.lastElementChild?.getClientRects().length
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      const next = Math.max(
        0.5,
        Math.min(4, runtime.current.zoom * Math.exp(-Math.max(-150, Math.min(150, delta)) * 0.002)),
      );
      runtime.current.zoom = next;
      runtime.current.changeZoom(next);
    };
    const keyboard = (e: KeyboardEvent) => {
      if (
        !dock.current?.lastElementChild?.getClientRects().length ||
        (e.target as HTMLElement)?.closest?.("input,textarea,select,[contenteditable=true]")
      )
        return;
      if (e.key === "Escape") {
        setTool(null);
        setOpen(false);
        return;
      }
      if (!(e.ctrlKey || e.metaKey)) return;
      if (["+", "=", "-", "0"].includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        runtime.current.changeZoom(
          e.key === "0" ? 1 : runtime.current.zoom + (e.key === "-" ? -0.1 : 0.1),
        );
      }
      if (e.key.toLowerCase() === "g") {
        e.preventDefault();
        e.stopPropagation();
        dock.current?.querySelector<HTMLInputElement>("input[inputmode=numeric]")?.select();
      }
    };
    const documents = [document, ...docs.map((item) => item.doc)];
    for (const d of documents) {
      d.addEventListener("wheel", wheel, { passive: false, capture: true });
      d.addEventListener("keydown", keyboard, true);
    }
    return () => {
      for (const d of documents) {
        d.removeEventListener("wheel", wheel, true);
        d.removeEventListener("keydown", keyboard, true);
      }
    };
  }, [docs]);
  function store(next: PdfMark[]) {
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setMarks(next);
    } catch (e) {
      setMessage(String(e));
    }
  }
  function commit(next: PdfMark[]) {
    undo.current = [...undo.current.slice(-39), marks];
    redo.current = [];
    store(next);
  }
  function history(direction: number) {
    const h = visit.current,
      i = h.index + direction;
    if (i < 0 || i >= h.pages.length) return;
    h.index = i;
    h.target = h.pages[i];
    go(h.target);
  }
  async function exportCopy() {
    setMessage("");
    setBusy(true);
    try {
      parsePageOrder(order, total);
      const filename =
        path
          .split(/[\\/]/)
          .pop()
          ?.replace(/\.pdf$/i, "") ?? "document";
      const dest = await save({
        defaultPath: filename + "-edited.pdf",
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (!dest) return;
      const normalize = (value: string) => value.replace(/\\/g, "/").toLowerCase();
      const source = await resolveDesktopDataPath(path);
      if (normalize(dest) === normalize(source))
        throw new Error(label("请选择副本文件名", "Choose a different filename"));
      await writeFile(dest, await editPdf(await readFile(source), marks, order, rotation, title));
      setMessage(label("已导出", "Saved") + " · " + dest);
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }
  const chosen = marks.find((item) => item.id === selected);
  const skipJump=useRef(false);
  function jump() {
    const n = Number(entry);
    if (!/^\d+$/.test(entry) || n < 1 || n > total) {
      setEntry(String(page));
      setMessage(label("页码范围", "Page range") + " 1–" + total);
      return;
    }
    setMessage("");
    go(n);
  }
  const commands = [
    {
      id: "outline",
      name: label("目录与书签", "Outline and bookmarks"),
      group: label("导航", "Navigation"),
      run: toggleOutline,
    },
    {
      id: "search",
      name: label("搜索文档", "Search document"),
      group: label("导航", "Navigation"),
      run: toggleSearch,
    },
    ...tools.map(([id, zh, en]) => ({
      id,
      name: label(zh, en),
      group: label("批注", "Annotations"),
      run: () => {
        setOpen(true);
        setTool(id);
      },
    })),
    {
      id: "export",
      name: label("导出副本", "Export copy"),
      group: label("文档", "Document"),
      run: () => {
        setOpen(true);
        requestAnimationFrame(() => {
          const target = dock.current?.querySelector<HTMLDetailsElement>("[data-export]");
          if (target) {
            target.open = true;
            target.scrollIntoView({ block: "nearest" });
          }
        });
      },
    },
  ];
  const action = (name: string, fn: () => void, disabled = false) => (
    <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={fn}>
      {name}
    </Button>
  );
  return (
    <>
      {docs.map((item) => (
        <PdfPageMarks
          book={bookId}
          key={item.index}
          {...item}
          tool={open ? tool : null}
          color={color}
          marks={marks}
          add={(mark) => {
            commit([...marks, mark]);
            setSelected(mark.id);
            if (mark.kind === "note") setTool(null);
          }}
        />
      ))}
      <div
        ref={dock}
        data-pdf-tools=""
        className={
          open
            ? "z-[54] flex w-80 max-w-[45%] shrink-0 flex-col border-l bg-background text-xs"
            : "contents text-xs"
        }
        onKeyDown={(e) => e.stopPropagation()}
      >
        {open && (
          <section
            aria-label={label("PDF 工具", "PDF tools")}
            className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 pb-12"
          >
            <div className="flex items-center justify-between">
              <strong>{label("PDF 工具", "PDF tools")}</strong>
              <button
                aria-label={label("关闭工具", "Close tools")}
                onClick={() => {
                  setTool(null);
                  setOpen(false);
                }}
              >
                <X size={16} />
              </button>
            </div>
            <div className="flex flex-wrap gap-1">
              {action(label("首页", "First"), () => go(1), page <= 1)}
              {action(label("末页", "Last"), () => go(total), page >= total)}
              {action(label("返回", "Back"), () => history(-1), visit.current.index <= 0)}
              {action(
                label("前进", "Forward"),
                () => history(1),
                visit.current.index >= visit.current.pages.length - 1,
              )}
              <select
                aria-label={label("缩放预设", "Zoom preset")}
                value={[0.5, 0.75, 1, 1.25, 1.5, 2, 3].includes(zoom) ? zoom : "custom"}
                onChange={(e) => changeZoom(Number(e.target.value))}
              >
                <option value="custom" disabled>
                  {Math.round(zoom * 100)}%
                </option>
                {[0.5, 0.75, 1, 1.25, 1.5, 2, 3].map((z) => (
                  <option key={z} value={z}>
                    {z * 100}%
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-wrap gap-1">
              {action(commands[0].name, toggleOutline)}
              {action(commands[1].name, toggleSearch)}
            </div>
            <details>
              <summary className="cursor-pointer">
                {label("自定义快捷工具", "Customize quick tools")}
              </summary>
              <input
                className="my-2 w-full rounded border p-1"
                aria-label={label("搜索命令", "Search commands")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {commands
                .filter((c) =>
                  (c.name + " " + c.group).toLowerCase().includes(query.trim().toLowerCase()),
                )
                .map((c) => (
                  <div key={c.id} className="flex items-center gap-2 border-b py-1">
                    <button className="flex-1 text-left" onClick={c.run}>
                      {c.group} · {c.name}
                    </button>
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={pinned.includes(c.id)}
                        aria-label={label("固定", "Pin") + " " + c.name}
                        onChange={() => pin(c.id)}
                      />
                      {label("固定", "Pin")}
                    </label>
                  </div>
                ))}
            </details>
            <fieldset>
              <legend>{label("页上批注", "Page annotations")}</legend>
              <div className="mt-1 flex flex-wrap gap-1">
                {tools.map(([id, zh, en]) => (
                  <Button
                    size="sm"
                    key={id}
                    aria-pressed={tool === id}
                    variant={tool === id ? "default" : "outline"}
                    onClick={() => setTool(tool === id ? null : id)}
                  >
                    {label(zh, en)}
                  </Button>
                ))}
                <input
                  type="color"
                  value={color}
                  aria-label={label("批注颜色", "Annotation color")}
                  onChange={(e) => setColor(e.target.value)}
                />
              </div>
            </fieldset>
            {tool && (
              <p>
                {tool === "note"
                  ? label("点书页放置便笺", "Click the page to place a note")
                  : label("在书页上拖动绘制；Esc 退出", "Drag on the page to draw. Escape exits.")}
              </p>
            )}
            <div className="flex gap-1">
              {action(
                label("撤销", "Undo"),
                () => {
                  const last = undo.current.pop();
                  if (last) {
                    redo.current.push(marks);
                    store(last);
                  }
                },
                !undo.current.length,
              )}
              {action(
                label("重做", "Redo"),
                () => {
                  const next = redo.current.pop();
                  if (next) {
                    undo.current.push(marks);
                    store(next);
                  }
                },
                !redo.current.length,
              )}
            </div>
            {marks.length > 0 && (
              <select
                className="w-full"
                aria-label={label("查找批注", "Find annotation")}
                value={chosen?.id ?? ""}
                onChange={(e) => {
                  setSelected(e.target.value);
                  const m = marks.find((item) => item.id === e.target.value);
                  if (m) go(m.page + 1);
                }}
              >
                <option value="">{label("选择批注", "Select annotation")}</option>
                {marks.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.page + 1} ·{" "}
                    {m.text ||
                      label(...(tools.find((t) => t[0] === m.kind)!.slice(1) as [string, string]))}
                  </option>
                ))}
              </select>
            )}
            {chosen && (
              <div className="space-y-1">
                <textarea
                  key={chosen.id + chosen.text}
                  defaultValue={chosen.text}
                  aria-label={label("批注内容", "Annotation text")}
                  placeholder={label("输入批注内容", "Write a note")}
                  className="w-full rounded border p-2"
                  onBlur={(e) => {
                    const text = e.target.value;
                    if (text !== chosen.text)
                      commit(marks.map((m) => (m.id === chosen.id ? { ...m, text } : m)));
                  }}
                />
                {action(label("删除这条批注", "Delete annotation"), () => {
                  commit(marks.filter((m) => m.id !== chosen.id));
                  setSelected("");
                })}
              </div>
            )}
            <KnowledgeNotes />
            <details data-export>
              <summary className="cursor-pointer">
                {label("编辑并导出 PDF 副本", "Edit and export a PDF copy")}
              </summary>
              <div className="mt-2 space-y-2">
                <label className="block">
                  {label("页序与范围", "Page order and range")}
                  <input
                    className="w-full rounded border p-1"
                    placeholder="3, 1-2, 3"
                    value={order}
                    onChange={(e) => setOrder(e.target.value)}
                  />
                </label>
                <p>
                  {label(
                    "留空导出整本。可提取、倒序、重复或省略页。",
                    "Leave blank for all pages. Extract, reverse, duplicate or omit pages.",
                  )}
                </p>
                <div className="flex gap-1">
                  {action(label("仅当前页", "Current page only"), () => setOrder(String(page)))}
                  {action(label("整本倒序", "Reverse pages"), () => setOrder(total + "-1"))}
                </div>
                <label>
                  {label("导出旋转", "Export rotation")}{" "}
                  <select value={rotation} onChange={(e) => setRotation(Number(e.target.value))}>
                    {[0, 90, 180, 270].map((v) => (
                      <option key={v} value={v}>
                        {v}°
                      </option>
                    ))}
                  </select>
                </label>
                <input
                  className="w-full rounded border p-1"
                  aria-label={label("文档标题", "Document title")}
                  placeholder={label("副本文档标题", "Copy document title")}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
                {action(label("保存 PDF 副本", "Save PDF copy"), () => void exportCopy(), busy)}
              </div>
            </details>
          </section>
        )}
        <div className="absolute bottom-0 left-0 right-0 z-[54] flex h-9 items-center justify-between gap-1 overflow-x-auto border-t bg-background px-2">
          {message && (
            <button
              className="block rounded border bg-background p-1"
              role="status"
              onClick={() => setMessage("")}
            >
              {message}
            </button>
          )}
          <div className="inline-flex shrink-0 items-center gap-1">
            <button
              disabled={page <= 1}
              aria-label={label("上一个物理页", "Previous PDF page")}
              onClick={() => go(page - 1)}
            >
              <ChevronLeft size={15} />
            </button>
            <input
              aria-label={label("当前页码", "Current PDF page")}
              title="Ctrl+G"
              inputMode="numeric"
              value={entry}
              onFocus={(e) => e.target.select()}
              className="w-10 bg-transparent text-center tabular-nums"
              onChange={(e) => setEntry(e.target.value)}
              onBlur={()=>{if(!skipJump.current)jump();skipJump.current=false;}}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape") {
                  skipJump.current=true;setEntry(String(page));e.currentTarget.blur();
                }
              }}
            />
            <span className="tabular-nums">/ {total || "—"}</span><ReaderAgent book={bookId} page={page} viewer={viewer}/>
            <button
              disabled={page >= total}
              aria-label={label("下一个物理页", "Next PDF page")}
              onClick={() => go(page + 1)}
            >
              <ChevronRight size={15} />
            </button>
            <button
              className="rounded px-1"
              title={label("PDF 工具", "PDF tools")}
              aria-label={label("PDF 工具", "PDF tools")}
              aria-expanded={open}
              onClick={() => {
                setOpen(!open);
                setTool(null);
              }}
            >
              <PencilRuler size={16} />
            </button>
          </div>
          <div className="flex items-center gap-2">
            {pinned
              .map((id) => commands.find((c) => c.id === id))
              .map(
                (c) =>
                  c && (
                    <button key={c.id} className="whitespace-nowrap" onClick={c.run}>
                      {c.name}
                    </button>
                  ),
              )}
            <button
              className="tabular-nums"
              aria-label={label("恢复实际大小", "Reset to actual size")}
              title="Ctrl+0"
              onClick={() => changeZoom(1)}
            >
              {Math.round(zoom * 100)}%
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
