import { Button } from "@/components/ui/button";
import { ollamaRequest, type RunningOllamaModel } from "@app/core/ai";
import type { AIEndpoint } from "@app/core/types";
import { useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

export function OllamaStatus({ endpoint, model }: { endpoint: AIEndpoint; model?: string }) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [models, setModels] = useState<RunningOllamaModel[] | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState("");
  const [probe, setProbe] = useState("");
  const action = useRef<AbortController | null>(null);
  useEffect(() => {
    setPending(false);
    setActionError("");
    setProbe("");
    return () => { action.current?.abort(); action.current = null; };
  }, [endpoint.id, endpoint.baseUrl, model]);
  const [refresh, setRefresh] = useState(0);
  const [updated, setUpdated] = useState("");
  useEffect(() => {
    const session = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const res = await ollamaRequest(endpoint, "ps", undefined,
          AbortSignal.any([session.signal, AbortSignal.timeout(5000)]));
        const data = await res.json();
        if (!Array.isArray(data.models)) throw new Error("Invalid /api/ps response");
        if (session.signal.aborted) return;
        setModels(data.models);
        setUpdated(new Date().toLocaleTimeString());
        setError("");
      } catch (err) {
        if (!session.signal.aborted) {
          setError(String(err));
          setModels(null);
        }
      } finally {
        if (!session.signal.aborted) timer = setTimeout(poll, 3000);
      }
    }
    void poll();
    return () => { session.abort(); clearTimeout(timer); };
  }, [endpoint, refresh]);

  async function perform(kind: "probe" | "pin") {
    if (!model || action.current) return;
    const controller = new AbortController();
    action.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(kind === "probe" ? 15000 : 120000)]);
    setPending(true);
    setActionError("");
    setProbe("");
    try {
      const start = performance.now();
      if (kind === "pin") {
        const res = await ollamaRequest(endpoint, "generate", { model, stream: false,
          keep_alive: -1 }, signal);
        if (!(await res.json()).done) throw new Error("Incomplete preload");
        if (!controller.signal.aborted) setRefresh(value => value + 1);
      } else {
        const res = await ollamaRequest(endpoint, "chat", { model, stream: false, think: false, keep_alive: -1,
          messages: [{ role: "user", content: "Reply OK." }],
          options: { num_predict: 4, temperature: 0 },
        }, signal);
        const reply = await res.json();
        if (!reply.done || !reply.message?.content?.trim()) throw new Error("Empty inference response");
        if (!controller.signal.aborted) setProbe((zh ? "推理通过" : "Inference verified") + " · " +
          Math.round(performance.now() - start) + " ms · " + new Date().toLocaleTimeString());
      }
    } catch (err) {
      if (!controller.signal.aborted) setActionError(String(err));
    } finally {
      if (action.current === controller) { action.current = null; setPending(false); }
    }
  }
  return <section aria-label="Ollama" className="space-y-2 rounded-md border p-3 text-xs">
    <div className="flex items-center justify-between">
      <strong>{zh ? "Ollama 管理台" : "Ollama status"}</strong>
      <span className="text-muted-foreground">{error ? (zh ? "连接失败" : "Offline") : updated}</span>
    </div>
    {error && <p role="alert">{error}</p>}
    {models?.length === 0 && <p>{zh ? "当前没有已加载的模型" : "No models loaded"}</p>}
    {models?.map(entry => <div key={entry.name}>
      <strong>{entry.name}</strong>
      <div>VRAM {(entry.size_vram / 2 ** 30).toFixed(2)} GiB · {zh ? "上下文" : "Context"} {entry.context_length ?? "—"} · {
        new Date(entry.expires_at).getFullYear() >= 2100 ? (zh ? "服务报告常驻" : "Reported resident") :
        new Date(entry.expires_at).toLocaleString()
      }</div>
    </div>)}
    {model && <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => void perform("pin")}>
      {pending ? (zh ? "处理中…" : "Working…") : (zh ? "加载并常驻 " : "Keep loaded ")}{model}
    </Button>}
    {model && models?.some(entry => entry.name === model) && <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => void perform("probe")}>
      {zh ? "验证实时推理" : "Verify inference"}
    </Button>}
    {probe && <p role="status">{probe}</p>}
    {actionError && <p role="alert">{actionError}</p>}
  </section>;
}
