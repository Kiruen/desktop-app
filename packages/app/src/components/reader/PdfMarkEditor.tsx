import { useState } from "react";
import type { PdfMark } from "@/lib/reader/pdf-edits";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

interface Props {
  mark: PdfMark;
  kindName: string;
  label: (zh: string, en: string) => string;
  close: () => void;
  save: (change: Pick<PdfMark, "text" | "color" | "author">) => void;
}
export function PdfMarkEditor({ mark, kindName, label, close, save }: Props) {
  const [text, setText] = useState(mark.text);
  const [author, setAuthor] = useState(mark.author ?? "");
  const [color, setColor] = useState(mark.color);
  const formatDate = (ms?: number) => ms ? new Date(ms).toLocaleString() : label("未记录", "Unrecorded");
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="z-[85] w-[min(94vw,28rem)] gap-4">
      <DialogTitle className="flex items-center gap-2">
        <span className="h-4 w-1 rounded-full" style={{ background: color }} />
        {kindName} · {label("第", "Page ")}{mark.page + 1}{label("页", "")}
      </DialogTitle>
      <label className="grid gap-1 text-sm">{label("批注内容", "Annotation text")}
        <textarea className="min-h-24 rounded-md border bg-background p-2" autoFocus value={text} onChange={e => setText(e.target.value)} />
      </label>
      <div className="grid grid-cols-[1fr_auto] gap-3 text-sm">
        <label className="grid gap-1">{label("作者", "Author")}
          <input className="min-w-0 rounded border bg-background px-2" value={author}
            placeholder={label("未记录", "Unrecorded")} onChange={e => setAuthor(e.target.value)} />
        </label>
        <label className="grid gap-1">{label("颜色", "Color")}
          <input type="color" className="rounded border" value={color} onChange={e => setColor(e.target.value)} />
        </label>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <dt>{label("创建时间", "Created")}</dt><dd>{formatDate(mark.createdAt)}</dd>
        <dt>{label("修改时间", "Modified")}</dt><dd>{formatDate(mark.modifiedAt)}</dd>
      </dl>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={close}>{label("取消", "Cancel")}</Button>
        <Button onClick={() => save({ text, author: author.trim() || undefined, color })}>{label("保存", "Save")}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
