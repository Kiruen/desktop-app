import { useOcrOptions, useOcrJobs, forget } from "@/lib/reader/page-ocr";
export function OcrSettings() {
  const s = useOcrOptions(),
    { jobs, status } = useOcrJobs();
  return (
    <section className="space-y-3">
      <h2>后台 OCR</h2>
      <label className="block">
        <input
          type="checkbox"
          checked={s.enabled}
          onChange={(e) => s.set({ enabled: e.target.checked })}
        />{" "}
        连续处理打开的 PDF 中的扫描页
      </label>
      <select
        aria-label="识别引擎"
        value={s.engine}
        onChange={(e) => s.set({ engine: e.target.value as "service" | "llm" })}
      >
        <option value="service">126 · 纯 OCR</option>
        <option value="llm">当前视觉语言模型</option>
      </select>
      <label className="block">
        服务地址 <input value={s.url} onChange={(e) => s.set({ url: e.target.value })} />
      </label>
      <label className="block">
        网格大小{" "}
        <input
          type="number"
          min={1}
          max={8}
          value={s.grid}
          onChange={(e) => s.set({ grid: Math.max(1, Math.min(8, +e.target.value)) })}
        />
      </label>
      <label className="block">
        <input
          type="checkbox"
          checked={s.absorb}
          onChange={(e) => s.set({ absorb: e.target.checked })}
        />{" "}
        合并相邻识别框
      </label>
      <label className="block">
        页间隔（毫秒）{" "}
        <input
          type="number"
          min={250}
          max={60000}
          value={s.delay}
          onChange={(e) => s.set({ delay: Math.max(250, Math.min(60000, +e.target.value)) })}
        />
      </label>
      <p role="status">{status || "等待书页"}</p>
      {Object.entries(jobs)
        .filter(([, j]) => j.state !== "text")
        .map(([key, j]) => (
          <details key={key}>
            <summary>
              第 {j.page} 页 · {j.state} · {j.lines.length} 行 · {j.ms} ms
            </summary>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap">
              {JSON.stringify(j, null, 2)}
            </pre>
            <button onClick={() => void forget(key)}>{s.enabled ? "重新排队" : "删除记录"}</button>
          </details>
        ))}
    </section>
  );
}
