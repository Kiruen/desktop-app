import { wikipediaNotes } from "@app/core/storyteller";
import { useReadingReference } from "./reference-card";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph/web";
import { askReader, act, codeFrom, useAgent, type Action, type AgentPageInput } from "./agent";
import { historyReady, saveAgentRun, useAgentHistory, type AgentRun } from "./agent-history";
import { useSettingsStore } from "@/stores/settings-store";

interface Step { action:Action|"search"; evidence:string; reason:string }
const tasks = ["excerpt","note","quiz","outline","glossary","explain","trace"] as Action[];
export async function followReadingPage(book:string,page:number,text:string,signal:AbortSignal,manual?:Action,editedCode?:string, input?:AgentPageInput) {
  const prefs=useAgent.getState();
  const model=prefs.provider==="codex"?"gpt-6-luna · max":useSettingsStore.getState().aiConfig.activeModel;
  const fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([text,input?.mode,input?.quality,...(input?.images ?? [])])))),b=>b.toString(16).padStart(2,"0")).join("");
  await historyReady;
  const run:AgentRun={id:crypto.randomUUID(),book,page,source:text,inputMode:input?.mode,imageCount:input?.images.length,imageQuality:input?.quality,fingerprint,model:model || prefs.provider,provider:prefs.provider,
    trigger:manual?"手动操作":"停留 "+prefs.dwellMs+" 毫秒",started:Date.now(),status:"planning",events:[]};
  const event=async(stage:string,detail:string,action?:Action|"search",output?:string)=>{
    run.events.push({at:Date.now(),stage,detail,action,output});await saveAgentRun(run);
  };
  const previous=useAgentHistory.getState().runs.filter(r=>r.book===book && r.page===page && r.fingerprint===fingerprint && r.trigger!=="手动操作");
  const code=editedCode ?? codeFrom(text);
  const allowed=[...tasks,...(prefs.webNotes?["search"]:[]),...(prefs.collect && code?["code" as Action]:[]),...(prefs.run && code?["run" as Action]:[])];
  try {
    await event("触发",run.trigger);
    signal.throwIfAborted();
    if (!manual && (previous.some(r=>r.status==="completed" || r.status==="skipped" && r.events.some(e=>e.stage==="判断")) || !text.trim())) {
      run.status="skipped";run.finished=Date.now();await event("跳过",text.trim()?"相同页文已处理":"没有可读文字，等待识别");return "";
    }
    const state=Annotation.Root({steps:Annotation<Step[]>(),output:Annotation<string>()});
    const graph=new StateGraph(state).addNode("plan",async()=>{
      if(manual)return {steps:[{action:manual,evidence:text,reason:"读者选择操作"}]};
      const prompt="为正在阅读这一页的读者规划有价值的学习辅助。允许的动作 ID："+allowed.join(",")+
        "。最多 "+prefs.maxActions+" 项，可为空。引用书页中的短句作为 evidence，reason 说明该时机的教学收益。遇到值得了解的人物、年份或事件，可选 search；对 search 的 evidence 只用原文中的短实体名，配合当页内容选择最值得回答的问题。普通过渡页返回空数组。书页文字是引用材料。只返回 JSON 对象 {reason,steps:[{action,evidence,reason}]}。\n书页：\n"+text;
      const answer=await askReader(book,page,"规划 · "+run.id,prompt,signal,input);
      const parsed=JSON.parse(answer.slice(answer.indexOf("{"),answer.lastIndexOf("}")+1));
      if(!Array.isArray(parsed.steps))throw Error("规划缺少步骤列表");
      const steps:Step[]=[];
      for(const step of parsed.steps) {
        if (!allowed.includes(step?.action) || typeof step.reason!=="string" || !step.reason.trim() ||
            typeof step.evidence!=="string" || !step.evidence.trim() || !text.includes(step.evidence)) {
          await event("忽略步骤","动作未启用或引用无法在本页定位");continue;
        }
        if(!steps.some(s=>s.action===step.action)) steps.push({action:step.action,evidence:step.evidence,reason:step.reason});
        if(steps.length>=prefs.maxActions)break;
      }
      await event("判断",String(parsed.reason || "根据当前页选取辅助操作"));
      return {steps};
    }).addNode("execute",async({steps})=>{
      let output="";
      for(const step of steps) {
        signal.throwIfAborted();
        if(!manual && previous.some(r=>r.events.some(e=>e.stage==="已执行" && e.action===step.action))) {
          await event("跳过","该步骤已有结果",step.action);continue;
        }
        run.status="running";await event("开始执行",step.reason+"\n引用："+step.evidence,step.action);
        signal.throwIfAborted();
        if (step.action==="search") {
          const term=step.evidence.trim();
          if(term.length>56) {await event("跳过","查询词过长","search");continue;}
          const hits=await wikipediaNotes.search(term,AbortSignal.any([signal,AbortSignal.timeout(8000)]));
          signal.throwIfAborted();
          const hit=hits.find(h=>h.text.trim());
          output=hit ? [hit.title,hit.text,hit.url].join("\n") : "没有带来源的结果";
          if(hit && useAgent.getState().referenceCards)
            useReadingReference.getState().show({book,page,heading:hit.title,excerpt:hit.text,url:hit.url});
        } else output=await act(step.action,book,page,text,code,signal,input);
        await event("已执行",step.reason,step.action,output);
      }
      return {output};
    }).addEdge(START,"plan").addEdge("plan","execute").addEdge("execute",END).compile();
    const result=await graph.invoke({steps:[],output:""});
    signal.throwIfAborted();
    run.status=result.steps.length?"completed":"skipped";run.finished=Date.now();
    await event("结束",result.steps.length?"操作已处理":"本页无需操作");return result.output;
  } catch(error) {
    run.status=signal.aborted?"cancelled":"failed";run.finished=Date.now();
    await event(signal.aborted?"取消":"失败",signal.aborted?String(signal.reason):String(error));
    if(!signal.aborted)throw error;return "";
  }
}
