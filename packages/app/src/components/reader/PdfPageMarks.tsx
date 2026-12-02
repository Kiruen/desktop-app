import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { MarkKind, Point, PdfMark } from "@/lib/reader/pdf-edits";

export function PdfPageMarks({
  doc,
  index,
  tool,
  color,
  marks,
  add,
}: {
  doc: Document;
  index: number;
  tool: MarkKind | null;
  color: string;
  marks: PdfMark[];
  add: (mark: PdfMark) => void;
}) {
  const canvas = doc.querySelector("canvas");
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
  if (!bounds?.width || !canvas) return null;
  const clamp = (n: number) => Math.max(0, Math.min(1, n));
  const point = (event: React.PointerEvent): Point => {
    const box = canvas.getBoundingClientRect();
    return [
      clamp((event.clientX - box.left) / box.width),
      clamp((event.clientY - box.top) / box.height),
    ];
  };
  const shape = (m: PdfMark) => {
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
        if (!tool || e.button !== 0) return;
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
        if (!m) return;
        const p = point(e);
        draft.current = { ...m, points: m.kind === "ink" ? [...m.points, p] : [m.points[0], p] };
        setPreview(draft.current);
      }}
      onPointerUp={(e) => {
        const m = draft.current;
        if (!m) return;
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
        add({
          ...m,
          points: m.kind === "note" ? [start] : m.kind === "ink" ? [...m.points, p] : [start, p],
        });
      }}
      onPointerCancel={() => {
        draft.current = null;
        setPreview(null);
      }}
    >
      {marks.filter((m) => m.page === index).map(shape)}
      {preview && shape(preview)}
    </svg>,
    doc.body,
  );
}
