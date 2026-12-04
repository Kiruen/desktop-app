import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { createDefaultTTSProfiles, listSpeechCatalog } from "@app/core/tts";
import { useTTSStore } from "@/stores/tts-store";
import { previewTTSConfig, stopTTSPreview } from "@/lib/tts/tts-preview";
import { Button } from "@/components/ui/button";

function voiceName(id: string, zh: boolean) {
  const code = id.match(/^(z|a|b)(f|m)_(.+)$/);
  if (!code) return id;
  const language = code[1] === "z" ? (zh ? "中文" : "Chinese") : (zh ? "英语" : "English");
  const gender = code[2] === "f" ? (zh ? "女声" : "Female") : (zh ? "男声" : "Male");
  return language + " · " + gender + " " + code[3] + " (" + id + ")";
}

export function SpeechVoicePicker() {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const config = useTTSStore(s => s.config);
  const update = useTTSStore(s => s.updateConfig);
  const kokoro = config.profiles.find(p => p.id === "lan-kokoro") ?? createDefaultTTSProfiles(config).find(p=>p.id==="lan-kokoro");
  const active = config.engine === "openai-compatible";
  const [voices, setVoices] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const [revision, retry] = useState(0);
  const [preview, setPreview] = useState(false);
  const previewOwned = useRef(false);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort("timeout"), 8000);
    let live = true;
    setVoices([]);
    setStatus(zh ? "获取音色中…" : "Loading voices…");
    listSpeechCatalog(config.openaiTtsBaseUrl, config.openaiTtsApiKey, controller.signal)
      .then(result => {
        if (!live) return;
        setVoices(result.voices);
        setStatus(result.voices.length + (zh ? " 种音色" : " voices"));
      }).catch(() => { if (live) setStatus(zh ? "音色目录暂不可用" : "Voice list unavailable"); })
      .finally(() => clearTimeout(timer));
    return () => { live = false; clearTimeout(timer); controller.abort(); };
  }, [active, config.openaiTtsBaseUrl, config.openaiTtsApiKey, revision, zh]);

  useEffect(() => () => {
    if (previewOwned.current) { stopTTSPreview(); previewOwned.current = false; }
  }, []);

  return <div className="space-y-2 rounded-md border border-border/60 bg-muted/30 p-2 text-xs">
    {kokoro && config.activeProfileId !== kokoro.id && <Button size="sm" variant="secondary"
      onClick={() => update({engine:kokoro.provider, activeProfileId:kokoro.id})}>
      {zh ? "使用 137 GPU 配音" : "Use GPU voices on 137"}
    </Button>}
    {active && <>
      <div className="flex items-center justify-between gap-2"><strong>{config.profiles.find(p=>p.id===config.activeProfileId)?.name}</strong>
        <button type="button" className="underline" onClick={()=>retry(n=>n+1)}>{zh?"刷新音色":"Refresh voices"}</button></div>
      <label className="block">{zh?"配音音色":"Narration voice"}
        <select className="mt-1 block w-full rounded-md border bg-background p-2 text-foreground"
          value={config.openaiTtsVoice} onChange={e=>{if(previewOwned.current){stopTTSPreview();previewOwned.current=false;setPreview(false);}
            update({openaiTtsVoice:e.target.value});}}>
          {[...new Set([config.openaiTtsVoice,...voices].filter(Boolean))].map(id=><option key={id} value={id}>{voiceName(id,zh)}</option>)}
        </select>
      </label>
      <div className="flex items-center justify-between gap-2"><span role="status">{status}</span>
        <Button size="sm" variant="outline" onClick={()=>{
          if(preview){stopTTSPreview();previewOwned.current=false;setPreview(false);return;}
          previewOwned.current=true;setPreview(true);
          void previewTTSConfig(/^z[fm]_/.test(config.openaiTtsVoice)||zh?"星空渐渐亮起，她想起第一次走进实验室的那个清晨。":"The stars came out as she remembered her first morning in the lab.",config,{
            onStateChange:s=>{if(s==="stopped"){previewOwned.current=false;setPreview(false);}},
            onEnd:()=>{previewOwned.current=false;setPreview(false);},
            onError:error=>{previewOwned.current=false;setPreview(false);setStatus((zh?"试听失败 · ":"Preview failed · ")+(error instanceof Error?error.message:String(error)));}
          });}}>
          {preview?(zh?"停止试听":"Stop preview"):(zh?"试听当前音色":"Preview selected voice")}
        </Button>
      </div>
    </>}
  </div>;
}
