import { useState } from "react";
import { BookOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";

const topics = [
  ["听懂第一页", "Your first page", "打开一本 PDF，停在想听的页，点击工具栏的说书人按钮。第一句生成后就能开讲，后面的字幕会陆续补上。先听一句，再用暂停检查页码和原文。", "Open a PDF at the page you want to hear and select Storyteller Mode. The first sentence can play while the rest is being prepared. Pause once to compare the subtitle with the page."],
  ["逐句控制与翻页", "Sentences and pages", "上一句和下一句在本页讲稿内移动。上一页和下一页切换书页，重播从本页开头讲起。点正文可选择文字。大跨度跳页后，先核对浮窗中的页码。", "Previous and next sentence move within this script. Page buttons change pages. Replay starts the current page again. Select text on the page or jump using the page number."],
  ["字幕、原文与浮窗", "Subtitles and highlighting", "打开原文高亮，听一句看一段。选中字幕可复制片段，复制按钮可取整页讲稿。拖动浮窗空白处调整位置；折叠后仍能看到当前句，也可在说书设置调透明度。", "Enable source highlighting to follow the passage. Select part of a subtitle or use Copy for the whole script. Drag a blank area to move the panel, collapse it for a mini subtitle, or adjust its opacity in storyteller settings."],
  ["选择书页输入", "Text, scans and diagrams", "普通文字先用纯文字。扫描书可选智能识图或 PDF 截图；小字图表可调高截图质量。在提示词预览里核对书页图片与正文。后台 OCR 的引擎、参数和任务记录在设置的 OCR 页。", "Start with text for a digital book. Use smart recognition or PDF screenshots for scans. Increase image quality for small labels. Inspect the attached page and text in the prompt preview. OCR settings show background jobs and engine options."],
  ["声音与语速", "Voice and speed", "在播放器调整速度和声音。系统语音可直接选已安装的音色。使用局域网语音时，到设置的语音朗读页填写服务地址，加载模型和音色，再试听。", "Use the player to change speed and voice. Pick an installed system voice, or configure the LAN speech endpoint in speech settings and load its models and voices."],
  ["详略、人称与口吻", "Detail and perspective", "想先听脉络，可以试摘要；想保留人物、年份和事件，先选均衡或逐段导读。第三人称用局外人的视角客观转述。调整后重播本页，即可听同一段的新版本。", "Try a brief summary for the outline, or balanced and paragraph-level settings for names, dates and events. Third person retells events from outside the story. Replay after changing settings to hear the new version."],
  ["听书体验与来源", "Callbacks and references", "听书体验可以调回忆和伏笔的频率，也可试术语解释、因果串讲和自测。高档位只增加考虑机会。遇到能解释当前内容的来源时，浮窗会短暂展示依据；这一页也可能直接讲完。", "Adjust callbacks and foreshadowing or try terminology, causes and recall questions. Higher frequencies give more opportunities. A reference appears when a spoken sentence uses relevant material."],
  ["预读与缓存", "Prefetch and cache", "播放时可以提前准备邻页。点缓存状态，按页查看已有讲稿及版本。要重做某页可清除本页；清除全书会影响本书各页的所有版本。语速和面板外观可以单独调整。", "Prefetch prepares nearby pages during playback. Select the cache indicator to inspect stored scripts and variants. Clear one page to regenerate it, or clear all versions for this book. Voice speed and panel appearance are separate controls."],
  ["提示词与生成历史", "Prompts and history", "打开本次提示词可看到模型收到的系统指令、书页文字、截图和耗时。在提示词管理里编写、启用或停用自己的风格要求；比较生成历史里的实际输入和输出。", "Open the prompt preview to inspect system instructions, page text, images and timing. Add or toggle a style instruction in prompt management, then compare requests and outputs in generation history."],
  ["阅读 Agent", "Reading agent", "在设置的 Agent 页选择推理服务，按需开启自主计划与检索。遇到适合的代码或知识点时，可检查触发它的原句、执行原因、结果及本书项目目录。", "Choose a provider in Agent settings and enable autonomous actions or lookup if desired. Review the source passage, rationale, result and per-book project when a code or knowledge task is triggered."],
  ["没声音或内容不对", "Troubleshooting", "先核对页码和当前句，再检查播放状态、系统输出设备及音色。字幕还在生成时查看模型连接和提示词；扫描页识别差时核对截图、OCR 与原文。只需重做一页时，清该页缓存后重播。", "Check the page, current sentence, playback state, output device and voice. For pending text, inspect the model connection and prompt. For a scan, compare the screenshot and OCR output. Clear the affected page and replay to regenerate it."],
] as const;

const storageKey = "story-guide-v1";
function savedProgress() {
  try {
    const record = JSON.parse(localStorage.getItem(storageKey) || "{}");
    return { step: Number.isInteger(record.step) && record.step >= 0 && record.step < topics.length ? Number(record.step) : 0, seen: record.seen === true };
  } catch { return { step: 0, seen: false }; }
}

export function StoryGuide({ zh }: { zh: boolean }) {
  const [progress, setProgress] = useState(savedProgress);
  const [open, setOpen] = useState(false);
  const title = zh ? "说书新手引导" : "Storyteller guide";
  const save = (step: number) => {
    const next = { step, seen: true };
    setProgress(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Available for this session. */ }
  };
  const select = (next: number) => save(Math.max(0, Math.min(next, topics.length - 1)));
  const topic = topics[progress.step];
  return <><button type="button" aria-label={title} title={title} className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-xs hover:bg-muted focus-visible:ring-2"
    onClick={() => { save(progress.step); setOpen(true); }}><BookOpen size={15}/>{!progress.seen && (zh ? "新手引导" : "Guide")}</button>
    {!progress.seen && <button type="button" className="text-xs underline" onClick={() => save(0)}>{zh ? "跳过" : "Skip"}</button>}
    <Dialog open={open} onOpenChange={setOpen}><DialogContent className="z-[105] flex max-h-[85dvh] w-[min(40rem,94vw)] max-w-none flex-col gap-3 overflow-y-auto rounded-xl p-5">
      <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{zh ? "选一个眼下想解决的问题，或从第一页开始。" : "Jump to a topic or start with your first page."}</DialogDescription></DialogHeader>
      <label className="grid gap-1 text-sm">{zh ? "章节目录" : "Topics"}<select className="w-full rounded-md border bg-background p-2" value={progress.step} onChange={e=>select(Number(e.target.value))}>{topics.map((t,i)=><option key={t[0]} value={i}>{i+1}. {t[zh?0:1]}</option>)}</select></label>
      <section aria-live="polite" className="space-y-2 rounded-lg bg-muted/50 p-4"><span className="text-xs text-muted-foreground">{progress.step+1} / {topics.length}</span><h3 className="font-semibold">{topic[zh?0:1]}</h3><p className="text-sm leading-7">{topic[zh?2:3]}</p></section>
      <div className="flex flex-wrap justify-end gap-2"><Button variant="ghost" onClick={()=>setOpen(false)}>{zh ? "稍后继续" : "Continue later"}</Button><Button variant="outline" disabled={progress.step===0} onClick={()=>select(progress.step-1)}>{zh ? "上一步" : "Back"}</Button><Button onClick={()=>{if(progress.step+1<topics.length) select(progress.step+1); else {save(0);setOpen(false);}}}>{progress.step+1===topics.length?(zh?"完成":"Finish"):(zh?"下一步":"Next")}</Button></div>
    </DialogContent></Dialog></>;
}
