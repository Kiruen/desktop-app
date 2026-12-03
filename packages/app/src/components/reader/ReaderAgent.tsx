import { useOcrJobs, ocrKey } from "@/lib/reader/page-ocr";
import { useEffect, useRef, useState } from "react";
import type { FoliateViewerHandle } from "./FoliateViewer";
import {
  act,
  suggest,
  actions,
  artifact,
  codeFrom,
  useAgent,
  type Action,
} from "@/lib/reader/agent";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
export function ReaderAgent({
  book,
  page,
  viewer,
}: { book: string; page: number; viewer: React.RefObject<FoliateViewerHandle | null> }) {
  const ocr = useOcrJobs((s) => s.jobs[ocrKey(book, page)]?.at);
  const { collect, run } = useAgent();
  const [open, setOpen] = useState(false),
    [output, setOutput] = useState(""),
    [code, setCode] = useState(""),
    [text, setText] = useState(""),
    [busy, setBusy] = useState(false);
  const [recommended, setRecommended] = useState<Action[]>([]);
  const version = useRef(0);
  useEffect(() => {
    const gen = ++version.current;
    setRecommended([]);
    setOutput("");
    setCode("");
    setText("");
    setBusy(false);
    if (page < 1) return;
    const timer = setTimeout(async () => {
      try {
        const value = (await viewer.current?.readAgentPage(page - 1)) ?? "";
        if (gen !== version.current) return;
        const snippet = codeFrom(value);
        setText(value);
        setCode(snippet);
        if (snippet && collect) await artifact(book, page, "code", snippet);
        if (
          gen !== version.current ||
          !snippet ||
          !run ||
          !/(?:运行|执行|run).{0,40}(?:javascript|js\b)|(?:javascript|js\b).{0,40}(?:运行|执行|run)/i.test(
            value,
          )
        )
          return;
        setOpen(true);
        setBusy(true);
        const result = await act("run", book, page, value, snippet);
        if (gen === version.current) setOutput(result);
      } catch (e) {
        if (gen === version.current) setOutput(String(e));
      } finally {
        if (gen === version.current) setBusy(false);
      }
    }, 100);
    return () => {
      clearTimeout(timer);
      version.current++;
    };
  }, [page, book, viewer, collect, run, ocr]);
  async function perform(action: Action) {
    const gen = version.current;
    setBusy(true);
    try {
      const r = await act(action, book, page, text, code);
      if (version.current === gen) setOutput(r);
    } catch (e) {
      if (version.current === gen) setOutput(String(e));
    } finally {
      if (version.current === gen) setBusy(false);
    }
  }
  return (
    <>
      <button type="button" className="px-2" onClick={() => setOpen(true)}>
        Agent
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogTitle>阅读 Agent · {page}</DialogTitle>
          <textarea
            aria-label="本页代码"
            className="min-h-24 w-full rounded border p-2 font-mono"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="本页代码，可编辑后运行"
          />
          <button
            disabled={busy || !text}
            onClick={async () => {
              const gen = version.current;
              setBusy(true);
              try {
                const items = await suggest(book, page, text);
                if (gen === version.current) setRecommended(items);
              } catch (e) {
                if (gen === version.current) setOutput(String(e));
              } finally {
                if (gen === version.current) setBusy(false);
              }
            }}
          >
            根据本页推荐操作
          </button>
          <div className="flex flex-wrap gap-2">
            {actions.map(([id, label]) => (
              <button
                className="rounded border px-2 py-1"
                key={id}
                disabled={busy}
                onClick={() => void perform(id)}
              >
                {recommended.includes(id) ? "推荐 · " : ""}
                {label}
              </button>
            ))}
          </div>
          <pre
            role="log"
            className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-slate-900 p-3 text-slate-100"
          >
            {busy ? "处理中…" : output || "等待操作"}
          </pre>
        </DialogContent>
      </Dialog>
    </>
  );
}
