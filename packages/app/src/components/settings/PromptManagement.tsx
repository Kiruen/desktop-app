import { StoryImages } from "../reader/StoryImages";
import { useState, useEffect } from "react";
import { useStorytellerStore } from "@app/core/stores";
import { turns, type ModelTurn } from "@app/core/storyteller";
import { ChevronRight, History, Plus, Sparkles, Trash2 } from "lucide-react";
export function PromptManagement() {
  const { settings, updateSettings } = useStorytellerStore();
  const presets = settings.promptPresets ?? [];
  const [history, setHistory] = useState<ModelTurn[]>([]),
    [filter, setFilter] = useState(""),
    [show, setShow] = useState(false);
  useEffect(() => {
    if (!show) {setHistory([]);return;}
    let active = true;
    const refresh = () =>
      void turns("getAll").then((rows) => {
        if (active) setHistory(rows.sort((a, b) => b.at - a.at));
      });
    refresh();
    window.addEventListener("reading-turns-changed", refresh);
    return () => {
      active = false;
      window.removeEventListener("reading-turns-changed", refresh);
    };
  }, [show]);
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <Sparkles className="h-3.5 w-3.5 text-amber-500" />
          说书风格提示词
        </h3>
        <button
          type="button"
          className="inline-flex h-7 items-center gap-1 rounded-md border border-border/70 bg-background/80 px-2.5 text-[11px] font-medium text-foreground shadow-2xs transition-colors hover:bg-muted"
          onClick={() =>
            updateSettings({
              promptPresets: [
                ...presets,
                { id: crypto.randomUUID(), name: "新风格", text: "", enabled: false },
              ],
            })
          }
        >
          <Plus className="h-3 w-3" />
          添加提示词
        </button>
      </div>
      {presets.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border/60 bg-muted/15 px-3 py-2.5 text-[11px] text-muted-foreground">
          暂无自定义风格预设，点击右上角「添加提示词」可追加额外说书指令。
        </p>
      ) : (
        <div className="space-y-2">
          {presets.map((p) => (
            <div key={p.id} className="space-y-2 rounded-xl border border-border/60 bg-muted/25 p-2.5">
              <div className="flex items-center gap-2">
                <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-background/70 px-2 py-1 text-[11px] font-medium text-foreground">
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 accent-amber-500"
                    checked={p.enabled}
                    onChange={(e) =>
                      updateSettings({
                        promptPresets: presets.map((r) =>
                          r.id === p.id ? { ...r, enabled: e.target.checked } : r,
                        ),
                      })
                    }
                  />
                  启用
                </label>
                <input
                  aria-label="提示词名称"
                  placeholder="风格名称"
                  className="h-7 min-w-0 flex-1 rounded-md border border-border/60 bg-background/80 px-2 text-xs font-medium text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  value={p.name}
                  onChange={(e) =>
                    updateSettings({
                      promptPresets: presets.map((r) =>
                        r.id === p.id ? { ...r, name: e.target.value } : r,
                      ),
                    })
                  }
                />
                <button
                  type="button"
                  aria-label="删除提示词"
                  title="删除提示词"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => updateSettings({ promptPresets: presets.filter((r) => r.id !== p.id) })}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <textarea
                aria-label="说书风格指令"
                placeholder="输入希望附加给说书人的风格或要求…"
                className="min-h-[68px] w-full resize-y rounded-md border border-border/60 bg-background/80 p-2 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                value={p.text}
                maxLength={1500}
                onChange={(e) =>
                  updateSettings({
                    promptPresets: presets.map((r) =>
                      r.id === p.id ? { ...r, text: e.target.value } : r,
                    ),
                  })
                }
              />
            </div>
          ))}
        </div>
      )}
      <details
        className="group rounded-xl border border-border/60 bg-muted/20"
        onToggle={(e) => setShow(e.currentTarget.open)}
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-xs font-medium text-foreground hover:bg-muted/30">
          <span className="flex items-center gap-1.5">
            <History className="h-3.5 w-3.5 text-muted-foreground" />
            模型生成历史
          </span>
          <ChevronRight className="h-3.5 w-3.5 text-muted-foreground transition-transform group-open:rotate-90" />
        </summary>
        <div className="space-y-2 border-t border-border/50 p-2.5">
          <input
            placeholder="按书页、模型或内容筛选"
            className="h-7 w-full rounded-md border border-border/60 bg-background/80 px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {history.length === 0 ? (
            <p className="py-1 text-center text-[11px] text-muted-foreground">暂无生成记录</p>
          ) : (
            <div className="max-h-60 space-y-2 overflow-y-auto pr-0.5">
              {history
                .filter((r) => (r.book + r.page + r.model + r.output).includes(filter))
                .map((r) => (
                  <details key={r.id} className="rounded-lg border border-border/50 bg-background/70 p-2 text-[11px]">
                    <summary className="cursor-pointer font-medium text-foreground">
                      {new Date(r.at).toLocaleString()} · {r.kind} · {r.page} · {r.model}
                    </summary>
                    <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-muted/40 p-2 font-mono text-[11px] leading-relaxed text-foreground/90">
                      {[r.system, r.input, r.output, r.error, r.ms + " ms"].filter(Boolean).join("\n\n")}
                    </pre>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <StoryImages disclosure group={r.imageGroup} count={r.imageCount ?? r.images?.length ?? 0} inline={r.images} />
                      <button
                        type="button"
                        className="ml-auto inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                        onClick={() => void turns("delete", r.id)}
                      >
                        <Trash2 className="h-3 w-3" />
                        删除这轮记录
                      </button>
                    </div>
                  </details>
                ))}
            </div>
          )}
        </div>
      </details>
    </section>
  );
}
