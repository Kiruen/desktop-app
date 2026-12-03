import { Button } from "@/components/ui/button";
import { NARRATION_CONTEXT, ollamaRequest, type RunningOllamaModel } from "@app/core/ai";
import type { AIEndpoint } from "@app/core/types";
import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";

export function OllamaStatus({ endpoint, model }: { endpoint: AIEndpoint; model?: string }) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [models, setModels] = useState<RunningOllamaModel[] | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState("");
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

  async function pin() {
    if (!model || pending) return;
    setPending(true);
    setActionError("");
    try {
      const res = await ollamaRequest(endpoint, "generate", { model, stream: false,
        keep_alive: -1, options: { num_ctx: NARRATION_CONTEXT } }, AbortSignal.timeout(120000));
      if (!(await res.json()).done) throw new Error("Incomplete preload");
      setRefresh(value => value + 1);
    } catch (err) { setActionError(String(err)); }
    finally { setPending(false); }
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
        new Date(entry.expires_at).getFullYear() >= 2100 ? (zh ? "常驻" : "Resident") :
        new Date(entry.expires_at).toLocaleString()
      }</div>
    </div>)}
    {model && <Button type="button" size="sm" variant="outline" disabled={pending} onClick={pin}>
      {pending ? (zh ? "加载中…" : "Loading…") : (zh ? "加载并常驻 " : "Keep loaded ")}{model}
    </Button>}
    {actionError && <p role="alert">{actionError}</p>}
  </section>;
}
