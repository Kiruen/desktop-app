import { useState, useEffect } from "react";
import { useStorytellerStore } from "@app/core/stores";
import { turns, type ModelTurn } from "@app/core/storyteller";
export function PromptManagement() {
  const { settings, updateSettings } = useStorytellerStore();
  const presets = settings.promptPresets ?? [];
  const [history, setHistory] = useState<ModelTurn[]>([]),
    [filter, setFilter] = useState(""),
    [show, setShow] = useState(false);
  useEffect(() => {
    if (!show) return;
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
    <section className="space-y-2">
      <h3>说书风格提示词</h3>
      {presets.map((p) => (
        <div key={p.id} className="space-y-1 rounded border p-2">
          <label>
            <input
              type="checkbox"
              checked={p.enabled}
              onChange={(e) =>
                updateSettings({
                  promptPresets: presets.map((r) =>
                    r.id === p.id ? { ...r, enabled: e.target.checked } : r,
                  ),
                })
              }
            />{" "}
            启用
          </label>
          <input
            aria-label="提示词名称"
            value={p.name}
            onChange={(e) =>
              updateSettings({
                promptPresets: presets.map((r) =>
                  r.id === p.id ? { ...r, name: e.target.value } : r,
                ),
              })
            }
          />
          <textarea
            aria-label="说书风格指令"
            className="w-full"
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
          <button
            onClick={() => updateSettings({ promptPresets: presets.filter((r) => r.id !== p.id) })}
          >
            删除提示词
          </button>
        </div>
      ))}
      <button
        onClick={() =>
          updateSettings({
            promptPresets: [
              ...presets,
              { id: crypto.randomUUID(), name: "新风格", text: "", enabled: false },
            ],
          })
        }
      >
        添加提示词
      </button>
      <details onToggle={(e) => setShow(e.currentTarget.open)}>
        <summary>模型生成历史</summary>
        <input
          placeholder="按书页、模型或内容筛选"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {history
          .filter((r) => (r.book + r.page + r.model + r.output).includes(filter))
          .map((r) => (
            <details key={r.id}>
              <summary>
                {new Date(r.at).toLocaleString()} · {r.kind} · {r.book} · {r.page} · {r.model}
              </summary>
              <pre className="max-h-56 overflow-auto whitespace-pre-wrap">
                {[r.system, r.input, r.output, r.error, r.ms + " ms"].filter(Boolean).join("\n\n")}
              </pre>
              {r.images?.map((src, i) => (
                <img key={i} src={src} alt={"输入图 " + (i + 1)} />
              ))}
              <button onClick={() => void turns("delete", r.id)}>删除这轮记录</button>
            </details>
          ))}
      </details>
    </section>
  );
}
