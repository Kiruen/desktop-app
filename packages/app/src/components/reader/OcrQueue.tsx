import { useEffect } from "react";
import { useSettingsStore } from "@/stores/settings-store";
import {
  useOcrOptions,
  useOcrJobs,
  ocrKey,
  record,
  recognize,
  type Job,
} from "@/lib/reader/page-ocr";
import type { FoliateViewerHandle } from "./FoliateViewer";
export function OcrQueue({
  book,
  page,
  total,
  viewer,
  story,
  pauseWork = false,
}: {
  book: string;
  page: number;
  total: number;
  story: boolean;
  pauseWork?: boolean;
  viewer: React.RefObject<FoliateViewerHandle | null>;
}) {
  const opts = useOcrOptions(),
    { ready, jobs } = useOcrJobs();
  useEffect(() => {
    if (!opts.enabled || !ready || !total || page < 1 || !viewer.current) return;
    if (pauseWork || (story && opts.engine === "llm")) {
      useOcrJobs.setState({ status: pauseWork ? "等待当前页面就绪" : "等待说书释放模型" });
      return;
    }
    const ctrl = new AbortController();
    const target = Array.from({ length: total }, (_, i) => ((page - 1 + i) % total) + 1).find(
      (p) => !jobs[ocrKey(book, p)],
    );
    if (!target) {
      useOcrJobs.setState({ status: "本书队列已完成" });
      return;
    }
    const timer = setTimeout(async () => {
      const start = Date.now();
      const ai = useSettingsStore.getState().aiConfig;
      const job: Job = {
        book,
        page: target,
        source: opts.engine === "service" ? opts.url : ai.activeModel,
        engine: opts.engine,
        grid: opts.grid,
        absorb: opts.absorb,
        at: start,
        ms: 0,
        state: "text",
        lines: [],
      };
      try {
        useOcrJobs.setState({ status: "检查第 " + target + " 页" });
        const scanSignal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(25000)]);
        const image = await viewer.current?.scanImage(target - 1, scanSignal);
        if (image && !ctrl.signal.aborted) {
          useOcrJobs.setState({ status: "正在识别第 " + target + " 页" });
          job.lines = await recognize(
            image,
            AbortSignal.any([ctrl.signal, AbortSignal.timeout(75000)]),
            book,
            target,
          );
          job.state = "done";
        }
      } catch (e) {
        job.state = "error";
        job.error = String(e);
      }
      if (!ctrl.signal.aborted) {
        job.ms = Date.now() - start;
        await record(job);
      }
    }, opts.delay);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [book, page, total, viewer, opts, ready, jobs, story, pauseWork]);
  return null;
}
