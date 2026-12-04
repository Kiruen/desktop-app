import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { readStoryImages } from "@app/core/storyteller";

export function StoryImages({group,inline,count,disclosure = false}: {
  group?: string; inline?: string[]; count: number; disclosure?: boolean;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const panel = useRef<HTMLDetailsElement>(null);
  const [opened,setOpened] = useState(false);
  useEffect(() => {
    const ancestors: HTMLDetailsElement[] = [];
    let node: Element | null = panel.current;
    while (node) {
      const details: HTMLDetailsElement | null = node.closest("details");
      if (!details) break;
      ancestors.push(details);
      node = details.parentElement;
    }
    const changed = () => setOpened(ancestors.every(element=>element.open));
    for (const details of ancestors) details.addEventListener("toggle",changed);
    changed();
    return () => {for (const details of ancestors) details.removeEventListener("toggle",changed);};
  },[disclosure,count]);
  const [record,setRecord] = useState<{key:string;items:string[]}>();
  const visible = !disclosure || opened;
  useEffect(() => {
    if (!visible || !group || inline?.length) {setRecord(undefined);return;}
    let active = true;
    void readStoryImages(group).then(items=>{if (active) setRecord({key:group,items});},
      ()=>{if (active) setRecord({key:group,items:[]});});
    return () => {active = false;};
  }, [visible,group,inline]);
  if (!count) return null;
  const items = inline?.length ? inline : record?.key === group ? record?.items : undefined;
  const content = visible && (items?.length ? <div className="flex gap-2 overflow-x-auto pb-1">
    {items.map((src,index)=><img key={index} src={src} alt={`Page ${index+1}`} className="h-28 w-auto rounded-lg border border-border/60 bg-background/80 p-0.5 object-contain shadow-2xs" />)}
  </div> : <small role="status">{items ? (zh?"截图暂时无法读取":"Image unavailable") : (zh?"读取截图中…":"Loading image…")}</small>);
  return disclosure ? <details ref={panel}>
    <summary>{zh?"输入截图":"Input images"} · {count}</summary>{content}
  </details> : content;
}
