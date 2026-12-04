import { useStorytellerStore } from "@app/core/stores";
import { AgentHistory } from "../settings/AgentHistory";
import { followReadingPage } from "@/lib/reader/reading-plan";
import { useAgentHistory } from "@/lib/reader/agent-history";
import { useOcrJobs, ocrKey } from "@/lib/reader/page-ocr";
import { useEffect, useRef, useState } from "react";
import type { FoliateViewerHandle } from "./FoliateViewer";
import {
  askReader, type AgentPageInput, suggest,
  actions,
  codeFrom,
  useAgent,
  type Action,
} from "@/lib/reader/agent";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Bot } from "lucide-react";
import { useTranslation } from "react-i18next";
export function ReaderAgent({
  book,
  page,
  viewer, active,
  paused = false,
}: { active:boolean; paused?:boolean; book: string; page: number; viewer: React.RefObject<FoliateViewerHandle | null> }) {
  const ocr = useOcrJobs((s) => s.jobs[ocrKey(book, page)]?.at);
  const { collect, run, automatic, dwellMs, provider, maxActions } = useAgent();
  const mode = useStorytellerStore(s=>s.settings.pageInputMode);
  const quality = useStorytellerStore(s=>s.settings.imageQuality);
  const source = useRef<AgentPageInput | undefined>(undefined);
  const latest=useAgentHistory(s=>s.runs.find(r=>r.page===page && r.book===book));
  const cancel=useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false),
    [output, setOutput] = useState(""),
    [code, setCode] = useState(""),
    [text, setText] = useState(""),
    [busy, setBusy] = useState(false);
  const [recommended, setRecommended] = useState<Action[]>([]);
  const version = useRef(0);
  const codeEdited = useRef(false);
  useEffect(() => {
    const gen = ++version.current;
    codeEdited.current = false;
    setRecommended([]);
    setOutput("");
    setCode("");
    setText("");
    setBusy(false);
    source.current = undefined;
    if (page < 1 || !active || (paused && !open) || !(automatic || collect || run || open)) return;
    const controller=new AbortController(); cancel.current=controller;
    const timer = setTimeout(async () => {
      try {
        setBusy(true);
        const snapshot = await viewer.current?.getStorytellerPageSnapshot({sectionIndex:page - 1, pageInputMode:mode, imageQuality:quality, signal:AbortSignal.any([controller.signal, AbortSignal.timeout(25000)])});
        if (!snapshot || controller.signal.aborted) return;
        const input: AgentPageInput = {mode, quality, images:snapshot.pageImages ?? []};
        source.current = input;
        const localOcr = useOcrJobs.getState().jobs[ocrKey(book,page)]?.lines.map(l=>l.text).join("\n");
        let value = [...new Set([snapshot.currentText, ...(snapshot.scanText ?? []), ...(snapshot.unassignedLines ?? [])].map(s=>s.trim()).filter(Boolean))].join("\n");
        if (!value.trim()) value = localOcr || "";
        if (!value.trim() && input.images.length) {
          value = await askReader(book,page,"识别本页原文","按阅读顺序转录整页截图的可见内容，包括代码、数字、表格。图示单独简述。只记录能看清的信息。",controller.signal,input);
        }
        if (gen !== version.current) return;
        const snippet = codeFrom(value);
        setText(value);
        if (!codeEdited.current) setCode(snippet);
        if (automatic) {
          setBusy(true);
          const result=await followReadingPage(book,page,value,controller.signal,undefined,undefined,input);
          if(gen===version.current) setOutput(result);
          return;
        }
        if (snippet && collect) await followReadingPage(book,page,value,controller.signal,"code",snippet,input);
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
        const result = await followReadingPage(book,page,value,controller.signal,"run",snippet,input);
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
  }, [page, book, viewer, active, paused, collect, run, ocr, automatic, dwellMs, provider, maxActions, mode, quality, automatic || collect || run || open]);
  async function perform(action: Action) {
    const gen = version.current;
    setBusy(true);
    try {
      const r = await followReadingPage(book,page,text,cancel.current?.signal ?? new AbortController().signal,action,code,source.current);
      if (version.current === gen) setOutput(r);
    } catch (e) {
      if (version.current === gen) setOutput(String(e));
    } finally {
      if (version.current === gen) setBusy(false);
    }
  }
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const latestStage = automatic && latest ? latest.events[latest.events.length - 1]?.stage : undefined;
  const agentLabel = latestStage ? `Agent · ${latestStage}` : "Agent";
  const agentTooltip = latestStage ? `${zh ? "阅读 Agent" : "Reader Agent"} · ${latestStage}` : zh ? "阅读 Agent" : "Reader Agent";
  return (
    <>
      <TooltipProvider delayDuration={200}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={agentLabel}
              className="relative inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              onClick={() => setOpen(true)}
            >
              <Bot size={16} />
              {latestStage && (
                <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-emerald-500" />
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent side="top">{agentTooltip}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] w-[min(640px,94vw)] overflow-y-auto p-5">
          <DialogTitle>阅读 Agent · {page}</DialogTitle>
          <label><input type="checkbox" checked={automatic} onChange={e=>useAgent.getState().set({automatic:e.target.checked})}/> 自主规划与执行</label>
          <p className="text-sm text-muted-foreground">跟随说书读取 · {{text:"纯文字", smart:"智能识图", image:"PDF 截图"}[mode]}{source.current?.images.length ? " · " + source.current.images.length + " 张图片" : ""}</p>
          <textarea
            aria-label="本页代码"
            className="min-h-24 w-full rounded border p-2 font-mono"
            value={code}
            onChange={(e) => {
              codeEdited.current = true;
              setCode(e.target.value);
            }}
            placeholder="本页代码，可编辑后运行"
          />
          <button
            disabled={busy || !text}
            onClick={async () => {
              const gen = version.current;
              setBusy(true);
              try {
                const items = await suggest(book, page, text, cancel.current?.signal, source.current);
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
