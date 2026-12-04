import { useState } from "react";
import { useAgentHistory } from "@/lib/reader/agent-history";
export function AgentHistory({book,page}:{book?:string;page?:number}) {
  const {runs,error}=useAgentHistory();
  const [query,setQuery]=useState("");
  const filtered=runs.filter(r=>(!book || r.book===book)&&(!page || r.page===page)&&
    [r.page,r.book,r.id,r.status,r.model,...r.events.map(e=>e.detail+" "+(e.output??""))].join(" ").toLowerCase().includes(query.toLowerCase()));
  const [visible,setVisible]=useState(30);
  return <section className="space-y-2" aria-label="执行记录"><h3 className="font-medium">执行记录</h3>
    <input placeholder="按页码、动作、结果或记录编号查找" aria-label="筛选执行记录" className="w-full rounded border p-2 text-sm" value={query} onChange={e=>setQuery(e.target.value)}/>
    {error && <p role="alert">{error}</p>}
    {!filtered.length && <p className="text-sm text-muted-foreground">暂无匹配记录</p>}
    {filtered.slice(0,visible).map(r=><details key={r.id} data-agent-status={r.status} className="rounded border p-2 text-sm">
      <summary className="cursor-pointer">第 {r.page} 页 · {r.events[r.events.length-1]?.stage} · {new Date(r.started).toLocaleTimeString()} {r.finished ? " · "+(r.finished-r.started)+" ms" : ""}</summary>
      <p className="break-all">{r.trigger} · {r.provider} · {r.model} · {r.book} · {r.id}</p>
      {r.inputMode && <p>书页读取 · {{ text:"纯文字", smart:"智能识图", image:"PDF 截图" }[r.inputMode]} · {r.imageCount} 张图片 · {r.imageQuality}</p>}
      <details><summary>当时的书页原文</summary><pre className="whitespace-pre-wrap">{r.source}</pre></details>
      <ol>{r.events.map((e,i)=><li key={i} className="mt-2"><b>{new Date(e.at).toLocaleTimeString()} · {e.stage} {e.action}</b>
        <p className="whitespace-pre-wrap">{e.detail}</p>{e.output && <pre className="whitespace-pre-wrap break-all">{e.output}</pre>}</li>)}</ol>
    </details>)}
    {filtered.length>visible && <button onClick={()=>setVisible(v=>v+30)}>显示更多</button>}
  </section>;
}
