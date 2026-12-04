import { create } from "zustand";
export interface AgentEvent { at:number; stage:string; detail:string; action?:string; output?:string }
export interface AgentRun {
  id:string; book:string; page:number; source:string; inputMode?:string; imageCount?:number; imageQuality?:string; fingerprint:string; provider:string; model:string;
  trigger:string; started:number; finished?:number;
  status:"planning"|"running"|"completed"|"skipped"|"cancelled"|"failed"|"interrupted"; events:AgentEvent[];
}
const session=crypto.randomUUID();
const db=new Promise<IDBDatabase>((resolve,reject)=>{
  const req=indexedDB.open("reader-agent-history",1);
  req.onupgradeneeded=()=>req.result.createObjectStore("runs",{keyPath:"id"});
  req.onsuccess=()=>resolve(req.result); req.onerror=()=>reject(req.error);
});
export const useAgentHistory=create<{runs:AgentRun[];error:string}>(()=>({runs:[],error:""}));
export const historyReady=db.then(database=>new Promise<void>((resolve,reject)=>{
  const req=database.transaction("runs").objectStore("runs").getAll();
  req.onsuccess=()=>{
    const runs=(req.result as (AgentRun & {session?:string})[]).map(run=>{
      if (run.session!==session && (run.status==="running" || run.status==="planning"))
        return {...run,status:"interrupted" as const};
      return run;
    });
    useAgentHistory.setState({runs:runs.sort((a,b)=>b.started-a.started)});resolve();
  };
  req.onerror=()=>reject(req.error);
}));
export async function saveAgentRun(run:AgentRun) {
  await historyReady;
  const row={...run,session,events:[...run.events]};
  const database=await db;
  await new Promise<void>((resolve,reject)=>{
    const tx=database.transaction("runs","readwrite");
    tx.objectStore("runs").put(row);
    tx.oncomplete=()=>resolve();tx.onabort=tx.onerror=()=>reject(tx.error);
  });
  useAgentHistory.setState(s=>({runs:[row,...s.runs.filter(r=>r.id!==row.id)].sort((a,b)=>b.started-a.started)}));
}
