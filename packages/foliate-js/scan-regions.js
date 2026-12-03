// Read horizontal text bands in page coordinates. Label a copy for the vision model.
export function labelScanParagraphs(canvas, quality) {
  const { width, height } = canvas;
  const context = canvas.getContext("2d");
  const pixels = context.getImageData(0, 0, width, height).data;
  const histogram = new Uint32Array(256);
  for (let i = 0; i < pixels.length; i += 16) histogram[pixels[i]]++;
  let paper = 255;
  let count = 0;
  while (paper > 0 && count < width * height / 16) count += histogram[paper--];
  const threshold = Math.min(205, paper - 36);
  const lines = [];
  let line;
  const gap = Math.max(1, Math.round(height / 850));
  for (let y = 0; y < height; y++) {
    let left = width, right = -1, ink = 0;
    for (let x = 0; x < width; x++) {
      if (pixels[(y * width + x) * 4] < threshold) {
        left = Math.min(left, x); right = x; ink++;
      }
    }
    if (ink < Math.max(3, width * 0.008)) continue;
    if (!line || y > line.bottom + gap + 1) {
      line = { left, right, top: y, bottom: y };
      lines.push(line);
    } else {
      line.left = Math.min(line.left, left); line.right = Math.max(line.right, right); line.bottom = y;
    }
  }
  const rows = lines.filter(r => r.bottom - r.top >= 2 && r.bottom - r.top < height * 0.08);
  const median = values => values.sort((a,b) => a-b)[Math.floor(values.length / 2)] ?? 0;
  const glyph = median(rows.map(row => row.bottom - row.top + 1));
  const margin = median(rows.map(row => row.left));
  const blocks = [];
  let block;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i], prior = rows[i-1];
    if (!block || row.top - prior.bottom > glyph * 1.45 || row.left > margin + glyph * 0.85 ||
        prior.right < width * 0.72 || block.length >= 7) {
      block = [];
      blocks.push(block);
    }
    block.push(row);
  }
  const smallPrint = rows.length >= 6 && glyph < 9;
  if (!blocks.length || blocks.length > 90) return { url: canvas.toDataURL("image/jpeg", quality), regions: [], smallPrint };
  const gutter = Math.max(32, Math.round(width * 0.055));
  const annotated = document.createElement("canvas");
  annotated.width = width + gutter;
  annotated.height = height;
  const paint = annotated.getContext("2d");
  paint.fillStyle = "white";
  paint.fillRect(0, 0, annotated.width, height);
  paint.drawImage(canvas, gutter, 0);
  paint.textBaseline = "top";
  paint.font = "bold " + Math.min(19, Math.max(12, glyph)) + "px sans-serif";
  const regions = blocks.map((group, index) => {
    paint.fillStyle = "#06489b";
    paint.fillText(String(index + 1), 2, group[0].top);
    paint.fillRect(gutter - 4, group[0].top, 2, group[group.length - 1].bottom - group[0].top + 1);
    return group.map(row => ({
      x: row.left / width, y: row.top / height,
      w: (row.right - row.left + 1) / width, h: (row.bottom - row.top + 1) / height,
    }));
  });
  try { return { url: annotated.toDataURL("image/jpeg", quality), regions, smallPrint }; }
  finally { annotated.width = annotated.height = 0; }
}
