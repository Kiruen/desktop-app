import { Bot, History, SlidersHorizontal, TextQuote } from "lucide-react";
import { useState } from "react";
import { Switch } from "@/components/ui/switch";
import { PromptManagement } from "./PromptManagement";
import { useAgent } from "@/lib/reader/agent";
import { AgentHistory } from "./AgentHistory";

export function AgentSettings() {
  const settings=useAgent();
  const [tab,setTab]=useState("settings");
  return <section className="reader-preferences">
    <header className="flex items-center gap-3"><span className="rounded-xl bg-primary/10 p-2.5 text-primary"><Bot size={22}/></span>
      <div><h2>阅读 Agent</h2><p>读取当前书页，在合适的段落整理学习资料。</p></div>
    </header>
    <nav className="flex gap-1 border-b" aria-label="阅读 Agent 页面">
      {([["settings","自动执行",SlidersHorizontal],["history","执行记录",History],["prompts","提示词与模型记录",TextQuote]] as const).map(([id,label,Icon])=>
        <button key={id} aria-pressed={tab===id} className="flex items-center gap-1.5 border-b-2 border-transparent px-2 py-2 text-sm aria-pressed:border-primary aria-pressed:text-primary" onClick={()=>setTab(id)}><Icon size={15}/>{label}</button>)}
    </nav>
    {tab==="settings" && <>
      <div className="preference-card">
        <label className="preference-row"><span><strong>自主规划与执行</strong><small>停留在书页时判断是否需要辅助，并记录每一步。</small></span>
          <Switch checked={settings.automatic} onCheckedChange={automatic=>settings.set({automatic})}/></label>
        <label className="preference-row"><span>推理服务</span><select value={settings.provider} onChange={e=>settings.set({provider:e.target.value as "model"|"codex"})}>
          <option value="model">当前 AI 端点</option><option value="codex">Codex CLI · gpt-6-luna · max</option></select></label>
        <label className="preference-row">停留多久后规划<select value={settings.dwellMs} onChange={e=>settings.set({dwellMs:Number(e.target.value)})}>{[800,1800,3500,6000].map(ms=><option key={ms} value={ms}>{ms/1000} 秒</option>)}</select></label>
        <label className="preference-row">每页动作上限<select value={settings.maxActions} onChange={e=>settings.set({maxActions:Number(e.target.value)})}>{[1,2,3].map(n=><option key={n}>{n}</option>)}</select></label>
      </div>
      <div className="preference-card"><h3>书页处理</h3>
        {([["webNotes","主动检索背景资料","只查询本页出现的姓名、事件或术语，并显示来源。"],["referenceCards","来源浮窗","讲到引用或检索结果时短暂展示，仍然停留在当前页。"],["collect","自动收集代码","按书、页码保存代码片段。"],["run","运行书中 JavaScript","在独立环境演示示例，记录控制台输出。"],["images","允许说书后台预读图片页","提前准备扫描页的讲稿。"]] as const).map(([key,name,help])=>
          <label className="preference-row" key={key}><span><strong>{name}</strong><small>{help}</small></span><Switch checked={settings[key]} onCheckedChange={value=>settings.set({[key]:value})}/></label>)}
      </div>
    </>}
    {tab==="history" && <div className="preference-card"><AgentHistory/></div>}
    {tab==="prompts" && <div className="preference-card"><PromptManagement/></div>}
  </section>;
}
