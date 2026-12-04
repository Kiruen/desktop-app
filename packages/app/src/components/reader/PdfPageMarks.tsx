import {useOcrJobs,ocrKey} from "@/lib/reader/page-ocr";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { hitsPdfMark, type MarkKind, type Point, type PdfMark } from "@/lib/reader/pdf-edits";

export function PdfPageMarks({
  book,doc,
  index,
  tool,
  color,
  marks,
  add,
  edit,
}: {
  book:string;doc: Document;
  index: number;
  tool: MarkKind | null;
  color: string;
  marks: PdfMark[];
  add: (mark: PdfMark) => void;
  edit: (mark: PdfMark) => void;
}) {
  const lines=useOcrJobs(s=>s.jobs[ocrKey(book,index+1)]?.lines);
  const canvas = doc.querySelector("#canvas");
  const [bounds, setBounds] = useState(() => canvas?.getBoundingClientRect());
  const [preview, setPreview] = useState<PdfMark | null>(null);
  const draft = useRef<PdfMark | null>(null);
  useEffect(() => {
    if (!canvas) return;
    const update = () => setBounds(canvas.getBoundingClientRect());
    const observer = new ResizeObserver(update);
    observer.observe(canvas);
    update();
    doc.addEventListener("scroll", update, true);
    return () => {
      observer.disconnect();
      doc.removeEventListener("scroll", update, true);
    };
  }, [canvas, doc]);
  const deferred = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(deferred.current), [doc, index, tool]);
  const hit = (clientX: number, clientY: number) => {
    const rect = canvas?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return;
    for (let i = marks.length - 1; i >= 0; i--) {
      const mark = marks[i];
      if (mark.page === index && hitsPdfMark(mark, clientX - rect.left, clientY - rect.top, rect.width, rect.height)) return mark;
    }
  };
  useEffect(() => {
    const openMark = (event: MouseEvent) => {
      if (event.button !== 0) return;
      const mark = hit(event.clientX, event.clientY);
      if (!mark) return;
      clearTimeout(deferred.current);
      event.preventDefault();
      event.stopImmediatePropagation();
      doc.getSelection()?.removeAllRanges();
      edit(mark);
    };
    doc.addEventListener("dblclick", openMark, true);
    return () => doc.removeEventListener("dblclick", openMark, true);
  }, [doc, index, canvas, marks, edit]);
  if (!bounds?.width || !canvas) return null;
  const clamp = (n: number) => Math.max(0, Math.min(1, n));
  const point = (event: React.PointerEvent): Point => {
    const box = canvas.getBoundingClientRect();
    return [
      clamp((event.clientX - box.left) / box.width),
      clamp((event.clientY - box.top) / box.height),
    ];
  };
  const shape = (m: PdfMark): React.ReactNode => {
    if (m.boxes?.length) return <g key={m.id} data-text-annotation={m.kind}>
      <title>{m.text}</title>
      {m.boxes.map(([x, y, right, bottom], i) => shape({ ...m, id: m.id + "-" + i, boxes: undefined, points: [[x,y],[right,bottom]] }))}
    </g>;
    const [a, b] = m.points[0],
      [c, d] = m.points[m.points.length - 1];
    const x = Math.min(a, c) * 1000,
      y = Math.min(b, d) * 1000,
      w = Math.abs(c - a) * 1000,
      h = Math.abs(d - b) * 1000;
    if (m.kind === "note")
      return (
        <g key={m.id}>
          <title>{m.text}</title>
          <circle cx={a * 1000} cy={b * 1000} r="9" fill={m.color} stroke="#614510" />
        </g>
      );
    if (m.kind === "ellipse") return <ellipse key={m.id} cx={x+w/2} cy={y+h/2} rx={w/2} ry={h/2} stroke={m.color} strokeWidth="2" fill="none"/>;
    if (m.kind === "line") return <line key={m.id} x1={a*1000} x2={c*1000} y1={b*1000} y2={d*1000} stroke={m.color} strokeWidth="2"/>;
    if (m.kind === "ink")
      return (
        <polyline
          key={m.id}
          points={m.points.map(([u, v]) => [u * 1000, v * 1000].join(",")).join(" ")}
          fill="none"
          stroke={m.color}
          strokeWidth="2"
        />
      );
    if (m.kind === "box" || m.kind === "highlight")
      return (
        <rect
          key={m.id}
          x={x}
          y={y}
          width={w}
          height={h}
          fill={m.kind === "box" ? "none" : m.color}
          fillOpacity=".34"
          stroke={m.kind === "box" ? m.color : "none"}
          strokeWidth="2"
        />
      );
    const line = y + h * (m.kind === "strike" ? 0.5 : 1);
    return (
      <line key={m.id} x1={x} x2={x + w} y1={line} y2={line} stroke={m.color} strokeWidth="2" />
    );
  };
  return createPortal(
    <svg
      data-pdf-marks=""
      viewBox="0 0 1000 1000"
      preserveAspectRatio="none"
      style={{
        position: "fixed",
        left: bounds.left,
        top: bounds.top,
        width: bounds.width,
        height: bounds.height,
        zIndex: 8,
        pointerEvents: tool ? "auto" : "none",
        touchAction: tool ? "none" : "auto",
        cursor: tool ? "crosshair" : "auto",
      }}
      onPointerDown={(e) => {
        if (!tool || !e.isPrimary || e.button !== 0) return;
        clearTimeout(deferred.current);
        e.stopPropagation();
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        draft.current = {
          id: crypto.randomUUID(),
          page: index,
          kind: tool,
          color,
          points: [point(e)],
          text: "",
        };
        setPreview(draft.current);
      }}
      onPointerMove={(e) => {
        const m = draft.current;
        if (!m || !e.isPrimary) return;
        const p = point(e);
        draft.current = { ...m, points: m.kind === "ink" ? [...m.points, p] : [m.points[0], p] };
        setPreview(draft.current);
      }}
      onPointerUp={(e) => {
        const m = draft.current;
        if (!m || !e.isPrimary) return;
        e.stopPropagation();
        draft.current = null;
        setPreview(null);
        const p = point(e),
          start = m.points[0];
        if (
          m.kind !== "note" &&
          Math.abs(start[0] - p[0]) + Math.abs(start[1] - p[1]) < 0.003 &&
          m.points.length <= 2
        )
          return;
        const result: PdfMark = {
          ...m,
          points: m.kind === "note" ? [start] : m.kind === "ink" ? [...m.points, p] : [start, p],
        };
        if (m.kind === "note" && Math.abs(start[0]-p[0]) + Math.abs(start[1]-p[1]) < .003 && hit(e.clientX, e.clientY)) {
          deferred.current = setTimeout(() => add(result), 500);
        } else add(result);
      }}
      onLostPointerCapture={() => {draft.current=null;setPreview(null);}}
      onPointerCancel={() => {
        draft.current = null;
        setPreview(null);
      }}
    >
      {lines?.map((r,i)=><text key={"ocr"+i} data-ocr-line="" x={r.x*1000} y={(r.y+r.h*.84)*1000} fontSize={r.h*1000} textLength={r.w*1000} lengthAdjust="spacingAndGlyphs" fill="transparent" style={{pointerEvents:tool?"none":"auto",userSelect:"text",cursor:"text"}}>{r.text}</text>)}
      {marks.filter((m) => m.page === index).map(shape)}
      {preview && shape(preview)}
    </svg>,
    doc.body,
  );
}
