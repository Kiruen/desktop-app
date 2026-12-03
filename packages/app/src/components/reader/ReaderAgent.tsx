import { AgentHistory } from "../settings/AgentHistory";
import { followReadingPage } from "@/lib/reader/reading-plan";
import { useAgentHistory } from "@/lib/reader/agent-history";
import { useOcrJobs, ocrKey } from "@/lib/reader/page-ocr";
import { useEffect, useRef, useState } from "react";
import type { FoliateViewerHandle } from "./FoliateViewer";
import {
  suggest,
  actions,
  codeFrom,
  useAgent,
  type Action,
} from "@/lib/reader/agent";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
export function ReaderAgent({
  book,
  page,
  viewer, active,
}: { active:boolean; book: string; page: number; viewer: React.RefObject<FoliateViewerHandle | null> }) {
  const ocr = useOcrJobs((s) => s.jobs[ocrKey(book, page)]?.at);
  const { collect, run, automatic, dwellMs, provider, maxActions } = useAgent();
  const latest=useAgentHistory(s=>s.runs.find(r=>r.page===page && r.book===book));
  const cancel=useRef<AbortController | null>(null);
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
    if (page < 1 || !active) return;
    const controller=new AbortController(); cancel.current=controller;
    const timer = setTimeout(async () => {
      try {
        const value = (await viewer.current?.readAgentPage(page - 1)) ?? "";
        if (gen !== version.current) return;
        const snippet = codeFrom(value);
        setText(value);
        setCode(snippet);
        if (automatic) {
          setBusy(true);
          const result=await followReadingPage(book,page,value,controller.signal);
          if(gen===version.current) setOutput(result);
          return;
        }
        if (snippet && collect) await followReadingPage(book,page,value,controller.signal,"code",snippet);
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
        const result = await followReadingPage(book,page,value,controller.signal,"run",snippet);
        if (gen === version.current) setOutput(result);
      } catch (e) {
        if (gen === version.current) setOutput(String(e));
      } finally {
        if (gen === version.current) setBusy(false);
      }
    }, automatic ? dwellMs : 100);
    return () => {
      controller.abort("翻页、切换任务或调整设置");
      clearTimeout(timer);
      version.current++;
    };
  }, [page, book, viewer, active, collect, run, ocr, automatic, dwellMs, provider, maxActions]);
  async function perform(action: Action) {
    const gen = version.current;
    setBusy(true);
    try {
      const r = await followReadingPage(book,page,text,cancel.current?.signal ?? new AbortController().signal,action,code);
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
        Agent{automatic && latest ? " · "+latest.events[latest.events.length-1]?.stage : ""}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] w-[min(640px,94vw)] overflow-y-auto p-5">
          <DialogTitle>阅读 Agent · {page}</DialogTitle>
          <label><input type="checkbox" checked={automatic} onChange={e=>useAgent.getState().set({automatic:e.target.checked})}/> 自主规划与执行</label>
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
                className="rounded-md border bg-muted/40 px-2.5 py-1.5 text-sm hover:bg-muted focus-visible:ring-2"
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
            className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted/60 p-3 font-mono text-xs"
          >
            {busy ? "处理中…" : output || "等待操作"}
          </pre>
          <AgentHistory book={book} page={page}/>
        </DialogContent>
      </Dialog>
    </>
  );
}
