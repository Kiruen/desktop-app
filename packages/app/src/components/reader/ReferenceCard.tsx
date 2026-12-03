import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink, X } from "lucide-react";
import { useReadingReference } from "@/lib/reader/reference-card";

export function ReferenceCard({book,page}:{book:string;page:number}) {
  const {card,dismiss}=useReadingReference();
  const [hover,setHover]=useState(false);
  useEffect(()=>{
    if(!card || card.book!==book || card.page!==page || hover)return;
    const timer=setTimeout(dismiss,8000);
    return ()=>clearTimeout(timer);
  },[card,hover,dismiss,book,page]);
  useEffect(()=>()=> {
    const state=useReadingReference.getState();
    if(state.card?.book===book && state.card.page===page) state.dismiss();
  },[book,page]);
  if (!card || card.book!==book || card.page!==page)return null;
  return <aside aria-label="来源速览" aria-live="polite" className="absolute right-3 top-12 z-40 w-[min(22rem,90%)] rounded-xl border bg-background p-3 shadow-lg"
    onMouseEnter={()=>setHover(true)} onMouseLeave={()=>setHover(false)} onFocus={()=>setHover(true)} onBlur={()=>setHover(false)}>
    <div className="flex items-center justify-between"><strong className="text-sm">{card.heading}</strong>
      <button onClick={dismiss} aria-label="关闭来源速览"><X size={16}/></button></div>
    {card.image && <img className="mt-2 max-h-36 w-full object-contain" src={card.image} alt="书页原文局部"/>}
    <blockquote className="my-2 max-h-32 overflow-auto border-l-2 border-primary/50 pl-3 text-sm">{card.excerpt}</blockquote>
    {card.url && <button className="flex items-center gap-1 text-xs underline" onClick={()=>void openUrl(card.url!)}>查看来源 <ExternalLink size={12}/></button>}
  </aside>;
}
