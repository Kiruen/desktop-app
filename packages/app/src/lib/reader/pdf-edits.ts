export type MarkKind = "highlight" | "underline" | "strike" | "box" | "ellipse" | "line" | "ink" | "note";
export type Point = [number, number];
export type LineBox = [number, number, number, number];
export interface PdfTextSelection { page: number; boxes: LineBox[]; text: string }

export function pdfTextSelection(range: Range, page: number, text: string): PdfTextSelection | undefined {
  const doc = range.startContainer.ownerDocument;
  const area = doc?.querySelector("#canvas")?.getBoundingClientRect();
  if (!doc || !area?.width || !area.height || !text.trim()) return;
  const ancestor = range.commonAncestorContainer;
  const walker = doc.createTreeWalker(ancestor, NodeFilter.SHOW_TEXT);
  const boxes: LineBox[] = [];
  const limit = (n: number) => Math.min(1, Math.max(0, n));
  for (let node = ancestor.nodeType === 3 ? ancestor : walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!range.intersectsNode(node) || !parent?.closest(".textLayer, [data-ocr-line]")) continue;
    const piece = doc.createRange();
    piece.selectNodeContents(node);
    if (node === range.startContainer) piece.setStart(node, range.startOffset);
    if (node === range.endContainer) piece.setEnd(node, range.endOffset);
    if (!piece.toString().trim()) continue;
    if (parent.matches("[data-ocr-line]")) {
      const line = parent as unknown as SVGTextElement;
      const [x, y, width, height] = (line.dataset.ocrLine ?? "").split(",").map(Number);
      const count = line.getNumberOfChars();
      const total = line.getComputedTextLength();
      if (width > 0 && height > 0 && count && total > 0) {
        const edge = (offset: number) => offset <= 0 ? x : offset >= count ? x + width
          : x + width * limit(line.getSubStringLength(0, offset) / total);
        const left = edge(piece.startOffset);
        const right = edge(piece.endOffset);
        if (right > left) boxes.push([limit(left), limit(y), limit(right), limit(y + height)]);
        continue;
      }
    }
    for (const r of piece.getClientRects()) {
      const box: LineBox = [limit((r.left-area.left)/area.width), limit((r.top-area.top)/area.height),
        limit((r.right-area.left)/area.width), limit((r.bottom-area.top)/area.height)];
      if (box[2] > box[0] && box[3] > box[1]) boxes.push(box);
    }
  }
  if (boxes.length) return { page, boxes, text };
}

export interface PdfMark {
  id: string;
  page: number;
  kind: MarkKind;
  color: string;
  points: Point[];
  boxes?: LineBox[];
  text: string;
  author?: string;
  createdAt?: number;
  modifiedAt?: number;
}

export function newPdfMark(mark: PdfMark, author: string): PdfMark {
  const now = Date.now();
  return { ...mark, author, createdAt: now, modifiedAt: now };
}

/** Hit-test in screen pixels so ink and thin lines remain selectable at any zoom. */
export function hitsPdfMark(mark: PdfMark, x: number, y: number, width: number, height: number) {
  const first = mark.points[0], last = mark.points[mark.points.length - 1];
  if (mark.kind === "note") {
    return Math.hypot((x - first[0] * width) / width * 1000, (y - first[1] * height) / height * 1000) <= 13;
  }
  if (mark.kind === "ink" || mark.kind === "line") {
    return mark.points.some((b, i) => {
      const a = mark.points[Math.max(0, i - 1)];
      const ax = a[0] * width, ay = a[1] * height;
      const dx = b[0] * width - ax, dy = b[1] * height - ay;
      const t = Math.max(0, Math.min(1, ((x-ax)*dx + (y-ay)*dy) / (dx*dx + dy*dy || 1)));
      return Math.hypot(x-ax-t*dx, y-ay-t*dy) <= 5;
    });
  }
  if (mark.kind === "ellipse") {
    const rx = Math.abs(last[0] - first[0]) * width / 2 + 3;
    const ry = Math.abs(last[1] - first[1]) * height / 2 + 3;
    return ((x - (first[0]+last[0])*width/2)/rx)**2 + ((y - (first[1]+last[1])*height/2)/ry)**2 <= 1;
  }
  const boxes = mark.boxes?.length ? mark.boxes : [[Math.min(first[0],last[0]), Math.min(first[1],last[1]), Math.max(first[0],last[0]), Math.max(first[1],last[1])]];
  return boxes.some(([left, top, right, bottom]) =>
    x >= left*width-3 && x <= right*width+3 && y >= top*height-3 && y <= bottom*height+3);
}
export function parsePageOrder(value: string, total: number): number[] {
  if (!value.trim()) return Array.from({ length: total }, (_, i) => i);
  const pages: number[] = [];
  for (const token of value.split(/[,，]/)) {
    const match = token.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    const start = Number(match?.[1]),
      end = Number(match?.[2] ?? start);
    if (!match || Math.min(start, end) < 1 || Math.max(start, end) > total)
      throw new Error("页码超出范围或格式无效");
    for (let i = start; ; i += end >= start ? 1 : -1) {
      pages.push(i - 1);
      if (pages.length > 20000) throw new Error("页数过多");
      if (i === end) break;
    }
  }
  return pages;
}
export async function editPdf(
  bytes: Uint8Array,
  marks: PdfMark[],
  order: string,
  turn: number,
  title: string,
) {
  const { PDFDocument, PDFHexString, PDFString, degrees } = await import("pdf-lib");
  const src = await PDFDocument.load(bytes);
  const pages = src.getPages();
  for (const mark of marks) {
    const page = pages[mark.page];
    if (!page || !mark.points.length) continue;
    const { x, y, width, height } = page.getCropBox();
    const angle = ((page.getRotation().angle % 360) + 360) % 360;
    const convert = ([u, v]: Point) => {
      const [a, b] =
        angle === 90
          ? [v, u]
          : angle === 180
            ? [1 - u, v]
            : angle === 270
              ? [1 - v, 1 - u]
              : [u, 1 - v];
      return [x + a * width, y + b * height];
    };
    const start = mark.points[0],
      end = mark.points[mark.points.length - 1];
    const l = Math.min(start[0], end[0]),
      r = Math.max(start[0], end[0]);
    const t = Math.min(start[1], end[1]),
      b = Math.max(start[1], end[1]);
    const points = mark.points.map(convert);
    const boxes = mark.boxes?.length ? mark.boxes : [[l, t, r, b]];
    const quad = boxes.flatMap(([left, top, right, bottom]) =>
      [[left, top], [right, top], [left, bottom], [right, bottom]].flatMap(p => convert(p as Point)));
    const xs = points.map((p) => p[0]),
      ys = points.map((p) => p[1]);
    const rect = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    if (mark.kind === "note") {
      rect[2] = rect[0] + 16;
      rect[3] = rect[1] + 16;
    }
    const subtype = {
      highlight: "Highlight",
      underline: "Underline",
      strike: "StrikeOut",
      box: "Square", ellipse: "Circle", line:"Line",
      ink: "Ink",
      note: "Text",
    }[mark.kind];
    const color = [1, 3, 5].map((i) => parseInt(mark.color.slice(i, i + 2), 16) / 255);
    const entry = src.context.obj({
      Type: "Annot",
      Subtype: subtype,
      Rect: rect,
      C: color,
      F: 4,
      ...(mark.kind === "line" ? { L: points.flat(), Border:[0,0,1.5] } : {}),
      NM: PDFHexString.fromText(mark.id),
      Contents: PDFHexString.fromText(mark.text),
      ...(mark.author ? { T: PDFHexString.fromText(mark.author) } : {}),
      ...(mark.createdAt ? { CreationDate: PDFString.fromDate(new Date(mark.createdAt)) } : {}),
      ...(mark.modifiedAt ? { M: PDFString.fromDate(new Date(mark.modifiedAt)) } : {}),
      ...(mark.kind === "ink" ? { InkList: [points.flat()], Border: [0, 0, 1.5] } : {}),
      ...(["highlight", "underline", "strike"].includes(mark.kind) ? { QuadPoints: quad } : {}),
      ...(mark.kind === "highlight" ? { CA: 0.35 } : {}),
    });
    page.node.addAnnot(src.context.register(entry));
  }
  for (const page of pages)
    if (turn) page.setRotation(degrees((page.getRotation().angle + turn + 360) % 360));
  let doc = src;
  if (order.trim()) {
    doc = await PDFDocument.create();
    for (const page of await doc.copyPages(src, parsePageOrder(order, pages.length)))
      doc.addPage(page);
  }
  if (title.trim()) doc.setTitle(title.trim());
  return doc.save();
}
