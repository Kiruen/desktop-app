import { Input } from "@/components/ui/input";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { SearchHit } from "@/lib/reader/search-results";

interface SearchBarProps {
  onSearch(query:string):void; onSelect(index:number):void; onClose():void; onStop():void;
  hits:SearchHit[]; progress:number|null; error:string; currentIndex:number;
}
export function SearchBar({onSearch,onSelect,onClose,onStop,hits,progress,error,currentIndex}:SearchBarProps) {
  const {t,i18n}=useTranslation(), zh=i18n.language.startsWith("zh");
  const [query,setQuery]=useState(""),[limit,setLimit]=useState(60);
  const move=(delta:number) => { if (hits.length) onSelect(currentIndex<0 ? (delta>0?0:hits.length-1) : (currentIndex+delta+hits.length)%hits.length); };
  const change=(value:string) => {setQuery(value);setLimit(60);onSearch(value);};
  return <div className="relative z-[45] border-b bg-background" onKeyDown={e => {
    if (e.key==="Escape") {e.preventDefault();onClose();}
    if (e.target instanceof HTMLInputElement && ["Enter","ArrowDown","ArrowUp"].includes(e.key) && !e.nativeEvent.isComposing) {
      e.preventDefault();move(e.shiftKey || e.key==="ArrowUp"?-1:1);
    }
  }}>
    <div className="flex items-center gap-2 px-3 py-2">
      <Search size={16}/><Input autoFocus aria-label={t("reader.searchInBook")} placeholder={t("reader.searchInBook")} value={query} onChange={e=>change(e.target.value)} className="h-8 flex-1"/>
      <button disabled={!hits.length} aria-label={zh?"上一条":"Previous match"} onClick={()=>move(-1)}><ChevronUp size={17}/></button>
      <button disabled={!hits.length} aria-label={zh?"下一条":"Next match"} onClick={()=>move(1)}><ChevronDown size={17}/></button>
      <button aria-label={zh?"关闭搜索":"Close search"} onClick={onClose}><X size={17}/></button>
    </div>
    {query.trim() && <section aria-label={zh?"搜索结果":"Search results"} className="absolute top-full left-0 w-[min(30rem,100%)] rounded-b-lg border bg-background shadow-lg">
      <div role="status" className="flex justify-between gap-2 border-b p-2 text-xs">
        <span>{error || (progress!==null ? (zh?"正在搜索 ":"Searching ")+Math.round(progress*100)+"% · " : "")}
        {error ? "" : hits.length ? (zh? hits.length+" 条结果" : hits.length+" matches") : progress===null ? (zh?"没有匹配结果":"No matches") : ""}</span>
        {progress!==null && <button onClick={onStop}>{zh?"停止":"Stop"}</button>}
      </div>
      <div className="max-h-[min(48vh,28rem)] overflow-y-auto">
        {hits.slice(0,limit).map((hit,i)=><button key={i} data-search-result={i} aria-current={currentIndex===i || undefined}
          className="block w-full border-b px-3 py-2 text-left text-sm hover:bg-muted aria-[current=true]:bg-muted" onClick={()=>onSelect(i)}>
          <span className="block text-xs font-medium text-muted-foreground">{hit.page===undefined ? hit.section : zh?"第 "+(hit.page+1)+" 页":"Page "+(hit.page+1)}</span>
          {hit.excerpt.pre}<mark>{hit.excerpt.match}</mark>{hit.excerpt.post}
        </button>)}
        {hits.length>limit && <button className="w-full p-2" onClick={()=>setLimit(v=>v+60)}>{zh?"显示更多":"Show more"}</button>}
      </div>
    </section>}
  </div>;
}
