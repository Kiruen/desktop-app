import { labelScanParagraphs } from "./scan-regions.js";
/**
 * PDF adapter for foliate-js
 * Converts PDF pages into foliate-js book format for rendering with fixed-layout renderer.
 * Uses PDF.js TextLayer for text selection support.
 */
import * as pdfjsLib from "pdfjs-dist";
import { configurePdfAssets } from "./pdf-assets.js";


const PDFJS_DOCUMENT_OPTIONS = {
  ...configurePdfAssets(pdfjsLib),
  useSystemFonts: true,
};

// Inline text_layer_builder CSS
const TEXT_LAYER_CSS = `
.textLayer {
  position: absolute;
  text-align: initial;
  inset: 0;
  overflow: clip;
  opacity: 1;
  line-height: 1;
  text-size-adjust: none;
  forced-color-adjust: none;
  transform-origin: 0 0;
  caret-color: CanvasText;
  z-index: 0;
  letter-spacing: normal;
  word-spacing: normal;
}
.textLayer.highlighting { touch-action: none; }
.textLayer :is(span, br) {
  color: transparent;
  position: absolute;
  white-space: pre;
  cursor: text;
  transform-origin: 0% 0%;
}
.textLayer {
  --min-font-size: 1;
  --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size));
  --min-font-size-inv: calc(1 / var(--min-font-size));
}
.textLayer > :not(.markedContent),
.textLayer .markedContent span:not(.markedContent) {
  z-index: 1;
  --font-height: 0;
  font-size: calc(var(--text-scale-factor) * var(--font-height));
  --scale-x: 1;
  --rotate: 0deg;
  transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv));
}
.textLayer .markedContent { display: contents; }
.textLayer span[role="img"] { user-select: none; cursor: default; }
.textLayer ::selection {
  background: rgba(0, 100, 255, 0.3);
}
.textLayer br::selection { background: transparent; }
.textLayer .endOfContent {
  display: block;
  position: absolute;
  inset: 100% 0 0;
  z-index: 0;
  cursor: default;
  user-select: none;
}
.textLayer.selecting .endOfContent { top: 0; }
`;

const ANNOTATION_LAYER_CSS = `
.annotationLayer {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
  transform-origin: 0 0;
}
.annotationLayer section {
  position: absolute;
  text-align: initial;
  pointer-events: auto;
  box-sizing: border-box;
  transform-origin: 0 0;
  user-select: none;
}
.annotationLayer :is(.linkAnnotation, .buttonWidgetAnnotation.pushButton) > a {
  position: absolute;
  font-size: 1em;
  top: 0; left: 0;
  width: 100%; height: 100%;
}
.annotationLayer :is(.linkAnnotation, .buttonWidgetAnnotation.pushButton):not(.hasBorder) > a:hover {
  opacity: 0.2;
  background-color: rgb(255 255 0);
}
.annotationLayer .linkAnnotation.hasBorder:hover {
  background-color: rgb(255 255 0 / 0.2);
}
.textLayer.selecting ~ .annotationLayer section {
  pointer-events: none;
}
`;

const NULL_CHAR = String.fromCharCode(0);
const removeNullCharacters = (str) => str.replaceAll(NULL_CHAR, "");
const normalizeSelectedText = (str) => removeNullCharacters(pdfjsLib.normalizeUnicode(str)).trim();

const getRangeTextWithLineBreaks = (range) => {
  try {
    const fragment = range.cloneContents();
    for (const node of fragment.querySelectorAll(".endOfContent")) {
      node.remove();
    }
    for (const node of fragment.querySelectorAll("br")) {
      node.replaceWith(fragment.ownerDocument.createTextNode("\n"));
    }
    return fragment.textContent || "";
  } catch {
    return "";
  }
};

const getSelectedText = (selection, container) => {
  const doc = container.ownerDocument;
  const view = doc.defaultView;
  const segments = [];
  let textWithExplicitLineBreaks = "";

  const walker = doc.createTreeWalker(container, view.NodeFilter.SHOW_TEXT);
  for (let i = 0; i < selection.rangeCount; i++) {
    const range = selection.getRangeAt(i);
    if (!range.intersectsNode(container)) continue;

    const rangeText = getRangeTextWithLineBreaks(range);
    if (rangeText.trim()) {
      textWithExplicitLineBreaks += `${textWithExplicitLineBreaks ? "\n" : ""}${rangeText}`;
    }

    walker.currentNode = container;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const parent = node.parentElement;
      if (!parent || parent.closest(".endOfContent")) continue;
      if (!range.intersectsNode(node)) continue;

      let start = 0;
      let end = node.nodeValue.length;
      if (range.startContainer === node) start = range.startOffset;
      if (range.endContainer === node) end = range.endOffset;
      const text = node.nodeValue.slice(start, end);
      if (!text) continue;

      const rect = parent.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      segments.push({
        text,
        left: rect.left,
        centerY: rect.top + rect.height / 2,
        height: rect.height || 1,
      });
    }
  }

  if (textWithExplicitLineBreaks.trim()) {
    return normalizeSelectedText(textWithExplicitLineBreaks);
  }

  if (segments.length === 0) {
    return normalizeSelectedText(selection.toString());
  }

  segments.sort((a, b) => {
    const tolerance = Math.max(2, Math.min(a.height, b.height) * 0.6);
    if (Math.abs(a.centerY - b.centerY) > tolerance) return a.centerY - b.centerY;
    return a.left - b.left;
  });

  const lines = [];
  for (const segment of segments) {
    const line = lines.at(-1);
    const tolerance = Math.max(2, segment.height * 0.6);
    if (!line || Math.abs(line.centerY - segment.centerY) > tolerance) {
      lines.push({ centerY: segment.centerY, height: segment.height, parts: [segment] });
      continue;
    }
    line.parts.push(segment);
    line.centerY = (line.centerY * (line.parts.length - 1) + segment.centerY) / line.parts.length;
    line.height = Math.max(line.height, segment.height);
  }

  const text = lines
    .map((line) =>
      line.parts
        .sort((a, b) => a.left - b.left)
        .map((segment) => segment.text)
        .join(""),
    )
    .join("\n");

  return normalizeSelectedText(text);
};

// Keep selectable text, links and reading highlights in page coordinates. Only the
// raster needs another PDF.js render when the gesture settles.
const pageRenderers = new WeakMap();
const visualOps = new Set(Object.entries(pdfjsLib.OPS)
  .filter(([name]) => /^(paint.*(?:Image|XObject)|stroke$|closeStroke$|fill$|eoFill$|.*[Ff]illStroke$|shadingFill$|beginAnnotation$)/.test(name))
  .map(([, value]) => value));

function render(page, doc, scale, retain, release) {
  if (!doc?.defaultView || !Number.isFinite(scale) || scale <= 0) return;
  let state = pageRenderers.get(doc);
  if (!state) {
    state = { scale: 0, timer: 0, task: null, generation: 0 };
    pageRenderers.set(doc, state);
    retain?.();
    doc.defaultView.addEventListener("pagehide", () => {
      state.generation++;
      clearTimeout(state.timer);
      state.task?.cancel();
      const visibleCanvas = doc.querySelector("#canvas canvas");
      if (visibleCanvas) visibleCanvas.width = visibleCanvas.height = 0;
      if (release) release();
      else page.cleanup();
    }, { once: true });
    void renderLayers(page, doc).catch(error => {
      if (doc.defaultView) console.error("PDF layers", error);
    });
  }
  const viewport = page.getViewport({ scale });
  const density = Math.min(devicePixelRatio || 1, Math.sqrt(8_388_608 / (viewport.width * viewport.height)),
    8192 / Math.max(viewport.width, viewport.height));
  if (state.scale === scale && state.density === density) return;
  state.scale = scale;
  state.density = density;
  const generation = ++state.generation;
  clearTimeout(state.timer);
  state.task?.cancel();
  const container = doc.querySelector("#canvas");
  container.style.width = viewport.width + "px";
  container.style.height = viewport.height + "px";
  for (const layer of doc.querySelectorAll(".textLayer,.annotationLayer")) layer.style.transform = "scale(" + scale + ")";
  const paint = async () => {
    if (!doc.defaultView || generation !== state.generation) return;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(viewport.width * density));
    canvas.height = Math.max(1, Math.floor(viewport.height * density));
    const task = page.render({ canvasContext: canvas.getContext("2d"), viewport,
      transform: density === 1 ? null : [density, 0, 0, density, 0, 0] });
    state.task = task;
    try {
      await task.promise;
      if (generation === state.generation && doc.defaultView) {
        const previous = container.firstElementChild;
        container.replaceChildren(doc.adoptNode(canvas));
        if (previous) previous.width = previous.height = 0;
      }
    } catch (error) {
      if (error?.name !== "RenderingCancelledException") {
        state.scale = 0;
        console.error("PDF raster", error);
      }
    } finally {
      if (!canvas.isConnected) canvas.width = canvas.height = 0;
      if (state.task === task) state.task = null;
    }
  };
  state.timer = setTimeout(paint, container.firstChild ? 120 : 0);
}
const renderLayers = async (page, doc) => {
  const viewport = page.getViewport({ scale: 1 });
  doc.documentElement.style.setProperty("--total-scale-factor", "1");
  doc.documentElement.style.setProperty("--user-unit", "1");
  doc.documentElement.style.setProperty("--scale-round-x", "1px");
  doc.documentElement.style.setProperty("--scale-round-y", "1px");
  // Render text layer
  const textContainer = doc.querySelector(".textLayer");
  if (textContainer) {
    textContainer.replaceChildren();
    try {
      const textLayer = new pdfjsLib.TextLayer({
        textContentSource: await page.streamTextContent({
          includeMarkedContent: true,
          disableNormalization: true,
        }),
        container: textContainer,
        viewport,
      });
      await textLayer.render();
    } catch (error) {
      console.error(`Failed to render PDF text layer for page ${page.pageNumber}.`, error);
    }

    // Hide offscreen canvases created by TextLayer
    for (const c of document.querySelectorAll(".hiddenCanvasElement")) {
      Object.assign(c.style, {
        position: "absolute",
        top: "0",
        left: "0",
        width: "0",
        height: "0",
        display: "none",
      });
    }

    if (!doc.defaultView) return;
    doc.__appPdfTextSelectionAbortController?.abort();
    const selectionAbortController = new AbortController();
    doc.__appPdfTextSelectionAbortController = selectionAbortController;
    const { signal } = selectionAbortController;
    const SelectionRange = doc.defaultView.Range;
    const endOfContent = doc.createElement("div");
    endOfContent.className = "endOfContent";
    textContainer.append(endOfContent);
    let previousSelectionRange = null;

    const resetEndOfContent = () => {
      textContainer.append(endOfContent);
      endOfContent.style.width = "";
      endOfContent.style.height = "";
      endOfContent.style.userSelect = "";
      textContainer.classList.remove("selecting");
      previousSelectionRange = null;
    };

    const moveEndOfContent = (selection) => {
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
        resetEndOfContent();
        return;
      }

      let range = null;
      for (let i = 0; i < selection.rangeCount; i++) {
        const candidate = selection.getRangeAt(i);
        if (candidate.intersectsNode(textContainer)) {
          range = candidate;
          break;
        }
      }

      if (!range) {
        resetEndOfContent();
        return;
      }

      textContainer.classList.add("selecting");

      const isModifyingStart =
        previousSelectionRange &&
        (range.compareBoundaryPoints(SelectionRange.END_TO_END, previousSelectionRange) === 0 ||
          range.compareBoundaryPoints(SelectionRange.START_TO_END, previousSelectionRange) === 0);

      let anchor = isModifyingStart ? range.startContainer : range.endContainer;
      if (anchor.nodeType === Node.TEXT_NODE) anchor = anchor.parentNode;
      if (anchor.classList?.contains("highlight")) anchor = anchor.parentNode;

      if (!isModifyingStart && range.endOffset === 0) {
        while (anchor && anchor !== textContainer && !anchor.previousSibling) {
          anchor = anchor.parentNode;
        }
        if (anchor?.previousSibling) anchor = anchor.previousSibling;
      }

      const parentTextLayer = anchor?.parentElement?.closest(".textLayer");
      if (parentTextLayer === textContainer && anchor.parentElement) {
        endOfContent.style.width = `${Math.ceil(viewport.width)}px`;
        endOfContent.style.height = `${Math.ceil(viewport.height)}px`;
        endOfContent.style.userSelect = "text";
        anchor.parentElement.insertBefore(
          endOfContent,
          isModifyingStart ? anchor : anchor.nextSibling,
        );
      }

      previousSelectionRange = range.cloneRange();
    };

    const handleCopy = (event) => {
      const selection = doc.getSelection();
      const text = selection ? getSelectedText(selection, textContainer) : "";
      if (!text || !event.clipboardData) return;
      event.clipboardData.setData("text/plain", text);
      event.preventDefault();
      event.stopPropagation();
    };
    textContainer.oncopy = handleCopy;
    doc.addEventListener("copy", handleCopy, { signal });

    // Panning + text selection cursor logic
    let isPanning = false;
    let startX = 0;
    let startY = 0;
    let scrollLeft = 0;
    let scrollTop = 0;
    let scrollParent = null;

    const findScrollableParent = (element) => {
      let current = element;
      while (current) {
        if (current !== document.body && current.nodeType === 1) {
          const style = window.getComputedStyle(current);
          const overflow = style.overflow + style.overflowY + style.overflowX;
          if (/(auto|scroll)/.test(overflow)) {
            if (
              current.scrollHeight > current.clientHeight ||
              current.scrollWidth > current.clientWidth
            ) {
              return current;
            }
          }
        }
        if (current.parentElement) current = current.parentElement;
        else if (current.parentNode?.host) current = current.parentNode.host;
        else break;
      }
      return window;
    };

    textContainer.onpointerdown = (e) => {
      const selection = doc.getSelection();
      const hasTextSelection = selection && selection.toString().length > 0;
      const elementUnderCursor = doc.elementFromPoint(e.clientX, e.clientY);
      const hasTextUnderneath =
        elementUnderCursor &&
        (elementUnderCursor.tagName === "SPAN" || elementUnderCursor.tagName === "P") &&
        elementUnderCursor.textContent.trim().length > 0;

      if (!hasTextUnderneath && !hasTextSelection) {
        isPanning = true;
        startX = e.screenX;
        startY = e.screenY;
        const iframe = doc.defaultView.frameElement;
        if (iframe) {
          scrollParent = findScrollableParent(iframe);
          if (scrollParent === window) {
            scrollLeft = window.scrollX || window.pageXOffset;
            scrollTop = window.scrollY || window.pageYOffset;
          } else {
            scrollLeft = scrollParent.scrollLeft;
            scrollTop = scrollParent.scrollTop;
          }
          textContainer.style.cursor = "grabbing";
        }
      } else {
        textContainer.classList.add("selecting");
      }
    };

    textContainer.onpointermove = (e) => {
      if (isPanning && scrollParent) {
        e.preventDefault();
        const dx = e.screenX - startX;
        const dy = e.screenY - startY;
        if (scrollParent === window) window.scrollTo(scrollLeft - dx, scrollTop - dy);
        else {
          scrollParent.scrollLeft = scrollLeft - dx;
          scrollParent.scrollTop = scrollTop - dy;
        }
      }
    };

    textContainer.onpointerup = () => {
      if (isPanning) {
        isPanning = false;
        scrollParent = null;
        textContainer.style.cursor = "grab";
      } else resetEndOfContent();
    };

    textContainer.onpointerleave = () => {
      if (isPanning) {
        isPanning = false;
        scrollParent = null;
        textContainer.style.cursor = "grab";
      }
    };

    doc.addEventListener(
      "selectionchange",
      () => {
        const selection = doc.getSelection();
        moveEndOfContent(selection);
        if (selection && selection.toString().length > 0) textContainer.style.cursor = "text";
        else if (!isPanning) textContainer.style.cursor = "grab";
      },
      { signal },
    );
    doc.addEventListener("pointerup", resetEndOfContent, { signal });
    doc.addEventListener("keyup", resetEndOfContent, { signal });
    doc.defaultView.addEventListener("blur", resetEndOfContent, { signal });

    textContainer.style.cursor = "grab";
  }

  // Render annotation layer (links etc.)
  const annotationDiv = doc.querySelector(".annotationLayer");
  if (annotationDiv) {
    annotationDiv.replaceChildren();
    const linkService = {
      goToDestination: () => {},
      getDestinationHash: (dest) => JSON.stringify(dest),
      addLinkAttributes: (link, url) => {
        link.href = url;
      },
    };
    try {
      await new pdfjsLib.AnnotationLayer({
        page,
        viewport: viewport.clone({ dontFlip: true }),
        div: annotationDiv,
        linkService,
      }).render({ annotations: await page.getAnnotations() });
    } catch {
      // Annotation rendering may fail for some pages
    }
  }
};

/**
 * Render a single PDF page and return src/onZoom for the fixed-layout renderer.
 */
const createPageShell = (viewport) => {

  const data = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${viewport.width}, height=${viewport.height}">
<style>
html, body {
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  overflow: hidden;
  background: #fff;
}
#canvas, #canvas canvas { display: block; }
#canvas canvas { width: 100%; height: 100%; filter: var(--app-pdf-filter, none); }
${TEXT_LAYER_CSS}
${ANNOTATION_LAYER_CSS}
</style>
</head>
<body>
<div id="canvas"></div>
<div class="textLayer"></div>
<div class="annotationLayer"></div>
</body>
</html>`;

  const src = URL.createObjectURL(new Blob([data], { type: "text/html" }));
  return { src, data };
};

/**
 * Render a page to a blob image (for cover)
 */
const renderPageAsBlob = async (page) => {
  const viewport = page.getViewport({ scale: 1 });
  const canvas = document.createElement("canvas");
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const canvasContext = canvas.getContext("2d");
  try {
    await page.render({ canvasContext, viewport }).promise;
    return await new Promise((resolve) => canvas.toBlob(resolve));
  } finally {
    canvas.width = canvas.height = 0;
    page.cleanup();
  }
};

const CJK_CHAR = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/u;
const OPEN_PUNCTUATION = /[\s([{"'“‘（《「『【]$/u;
const CLOSE_PUNCTUATION = /^[\s,.;:!?)\]}'"”’。，、！？；：）》」』】]/u;

const needsInsertedSpace = (previous, next) => {
  if (!previous || !next) return false;
  if (OPEN_PUNCTUATION.test(previous) || CLOSE_PUNCTUATION.test(next)) return false;

  const previousChar = previous.at(-1);
  const nextChar = next.at(0);
  if (!previousChar || !nextChar) return false;
  if (CJK_CHAR.test(previousChar) || CJK_CHAR.test(nextChar)) return false;

  return true;
};

const joinPDFLine = (items) => {
  let line = "";
  for (const item of items) {
    const text = item.str ?? "";
    if (!text) continue;
    if (needsInsertedSpace(line, text)) line += " ";
    line += text;
  }
  return line.replace(/\s+/g, " ").trim();
};

const extractPageText = async (page, marginLines) => {
  const textContent = await page.getTextContent();
  const lines = [];
  let currentLine = [];
  let currentY = null;
  const yTolerance = 2.5;
  const tallest = marginLines ? textContent.items.reduce((max, item) => Math.max(max, item.height || 0), 0) : 0;

  const flushLine = () => {
    const line = joinPDFLine(currentLine);
    if (line) {
      lines.push(line);
      const [, bottom, , top] = page.view;
      if (marginLines && currentY != null && line.length <= 72 && !/[。！？.!?]$/u.test(line) &&
          currentLine.every(item => item.height <= tallest * 0.8) &&
          (currentY > top - (top - bottom) * 0.055 || currentY < bottom + (top - bottom) * 0.04)) {
        if (page.rotate === 0) {
          const [left, , right] = page.view;
          const start = Math.min(...currentLine.map(item => item.transform[4]));
          const end = Math.max(...currentLine.map(item => item.transform[4] + item.width));
          const height = Math.max(...currentLine.map(item => item.height));
          marginLines.push({ text: line, x: (start - left - 2) / (right - left),
            y: (top - currentY - height - 2) / (top - bottom),
            w: (end - start + 4) / (right - left), h: (height + 5) / (top - bottom) });
        }
      }
    }
    currentLine = [];
    currentY = null;
  };

  for (const item of textContent.items ?? []) {
    if (!item?.str && !item?.hasEOL) continue;

    const y = item.transform?.[5];
    if (currentY != null && typeof y === "number" && Math.abs(y - currentY) > yTolerance) {
      flushLine();
    }

    if (typeof y === "number") currentY = y;
    currentLine.push(item);

    if (item.hasEOL) flushLine();
  }

  flushLine();
  return lines.join("\n").trim();
};

const createPageTextDocument = async (page, pageNumber) => {
  const marginLines = [];
  const text = await extractPageText(page, marginLines);
  const doc = document.implementation.createHTMLDocument(`Page ${pageNumber}`);
  doc.documentElement.lang = "und";
  doc.body.textContent = text;
  if (marginLines.length) doc.body.dataset.marginLines = JSON.stringify(marginLines);
  return doc;
};

const fakePageCfi = (pageIndex) => `epubcfi(/6/${(pageIndex + 1) * 2})`;

const loadPDFFromFile = async (file) => {
  const arrayBuffer = await file.arrayBuffer();
  return pdfjsLib.getDocument({
    ...PDFJS_DOCUMENT_OPTIONS,
    data: new Uint8Array(arrayBuffer),
  }).promise;
};

const loadPDFFromURL = async (url) =>
  pdfjsLib.getDocument({
    ...PDFJS_DOCUMENT_OPTIONS,
    url,
    rangeChunkSize: 65536,
    disableAutoFetch: true,
    disableStream: false,
  }).promise;

const makeTOCItem = async (item, pdf) => {
  let pageIndex = undefined;
  if (item.dest) {
    try {
      const dest = typeof item.dest === "string" ? await pdf.getDestination(item.dest) : item.dest;
      if (dest?.[0]) pageIndex = await pdf.getPageIndex(dest[0]);
    } catch (e) {
      console.warn("Failed to get page index for TOC item:", item.title, e);
    }
  }
  return {
    label: item.title,
    href: item.dest ? JSON.stringify(item.dest) : "",
    index: pageIndex,
    subitems: item.items?.length
      ? await Promise.all(item.items.map((i) => makeTOCItem(i, pdf)))
      : null,
  };
};

/**
 * Create a foliate-js compatible book object from a PDF file
 */
export const makePDF = async (file) => {
  const pdf = await loadPDFFromFile(file);
  return _buildPDFBook(pdf, file.name);
};

/**
 * Create a foliate-js compatible book object from a PDF URL with Range support.
 * pdf.js will use HTTP Range requests to lazily load pages on demand,
 * avoiding loading the entire file into memory upfront.
 */
export const makePDFFromURL = async (url, fileName) => {
  const pdf = await loadPDFFromURL(url);
  return _buildPDFBook(pdf, fileName);
};

export const extractPDFChapters = async (file, options = {}) => {
  const pdf = await loadPDFFromFile(file);
  const chapters = [];

  try {
    for (let i = 0; i < pdf.numPages; i++) {
      const pageNumber = i + 1;
      const page = await pdf.getPage(pageNumber);
      const text = await extractPageText(page);
      const normalized = text.replace(/\n{3,}/g, "\n\n").trim();
      options.onProgress?.({
        page: pageNumber,
        totalPages: pdf.numPages,
        textLength: normalized.length,
      });
      if (!normalized) continue;

      const cfi = fakePageCfi(i);
      chapters.push({
        index: i,
        title: `Page ${pageNumber}`,
        content: normalized,
        segments: [{ text: normalized, cfi }],
      });
    }
  } finally {
    await pdf.destroy();
  }

  return chapters;
};

async function _buildPDFBook(pdf, fileName) {
  const numPages = pdf.numPages;
  const firstPage = await pdf.getPage(1);
  const viewport = firstPage.getViewport({ scale: 1 });

  const book = { rendition: { layout: "pre-paginated" } };

  // Metadata
  const { metadata, info } = (await pdf.getMetadata()) ?? {};
  book.metadata = {
    title: metadata?.get?.("dc:title") ?? info?.Title ?? fileName?.replace(/\.pdf$/i, ""),
    author: metadata?.get?.("dc:creator") ?? info?.Author,
    contributor: metadata?.get?.("dc:contributor"),
    description: metadata?.get?.("dc:description") ?? info?.Subject,
    language: metadata?.get?.("dc:language"),
    publisher: metadata?.get?.("dc:publisher"),
    subject: metadata?.get?.("dc:subject"),
    identifier: metadata?.get?.("dc:identifier"),
    source: metadata?.get?.("dc:source"),
    rights: metadata?.get?.("dc:rights"),
  };

  // TOC
  const outline = await pdf.getOutline();
  book.toc = outline ? await Promise.all(outline.map((item) => makeTOCItem(item, pdf))) : null;

  // If no outline, create a simple page list
  if (!book.toc || book.toc.length === 0) {
    const step = Math.max(1, Math.floor(numPages / 20));
    book.toc = [];
    for (let i = 0; i < numPages; i += step) {
      book.toc.push({ label: `Page ${i + 1}`, href: JSON.stringify(i), index: i });
    }
  }

  // Sections - one per page
  // Every PDF iframe loads the same HTML scaffold. Its content and natural
  // dimensions come from its own PDF page after the iframe loads.
  let pageShell;
  const textDocumentCache = new Map();
  const maxTextDocuments = 12;
  const mountedPages = new Map();
  const retainPage = (index) => mountedPages.set(index, (mountedPages.get(index) ?? 0) + 1);
  const releasePage = (index, page) => {
    const next = (mountedPages.get(index) ?? 0) - 1;
    if (next > 0) mountedPages.set(index, next);
    else {
      mountedPages.delete(index);
      page?.cleanup?.();
    }
  };
  const cleanupPageIfIdle = (index, page) => {
    if (!mountedPages.has(index)) page?.cleanup?.();
  };
  const raceAbort = (promise, signal) => {
    if (!signal) return promise;
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const onAbort = () =>
        reject(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  };
  book.sections = Array.from({ length: numPages }, (_, i) => ({
    id: i,
    referenceImage: async (quote) => {
      const page = await pdf.getPage(i+1);
      const canvas=document.createElement("canvas");
      try {
        const items = (await page.getTextContent()).items.filter(item => item.str?.trim());
        const normalize = text => text.replace(/\s/g,"").toLowerCase();
        const needle = normalize(quote).slice(0,32);
        if (needle.length < 3) return;
        const strings = items.map(item=>normalize(item.str));
        let offset = strings.join("").indexOf(needle);
        if (offset < 0) return;
        let idx = 0;
        while (idx < items.length && offset >= strings[idx].length) offset -= strings[idx++].length;
        const item = items[idx]; if(!item) return;
        const unit = page.getViewport({scale:1});
        const viewport = page.getViewport({scale:720/unit.width});
        const [x,y] = viewport.convertToViewportPoint(item.transform[4],item.transform[5]);
        const height=Math.min(185,Math.ceil(viewport.height)), top=Math.max(0,Math.min(viewport.height-height,y-height/2));
        canvas.width=720;canvas.height=height;
        const ctx=canvas.getContext("2d");
        await page.render({canvasContext:ctx,viewport,transform:[1,0,0,1,0,-top]}).promise;
        const lineHeight=Math.max(8,item.height*viewport.scale),w=Math.max(10,Math.min(715-x,item.width*viewport.scale));
        ctx.strokeStyle="#ad5820";ctx.lineWidth=2;ctx.beginPath();
        ctx.ellipse(x+w/2,y-top-lineHeight*.36,w/2+3,lineHeight*.72,0,0,2*Math.PI);ctx.stroke();
        return canvas.toDataURL("image/jpeg",.76);
      } finally {canvas.width=0;canvas.height=0;cleanupPageIfIdle(i, page);}
    },
    hasStoryVisuals: async (signal) => {
      signal?.throwIfAborted();
      const page = await raceAbort(pdf.getPage(i + 1), signal);
      try {
        const { fnArray } = await raceAbort(page.getOperatorList(), signal);
        return fnArray.some(op => visualOps.has(op));
      } finally { cleanupPageIfIdle(i, page); }
    },
    renderStoryImage: async (quality, includeDetails = false, signal, ocrOnly = false, fastOverview = false, margins = []) => {
      signal?.throwIfAborted();
      const page = await raceAbort(pdf.getPage(i + 1), signal);
      const draw = async (params) => {
        signal?.throwIfAborted();
        const task = page.render(params);
        const cancel = () => task.cancel();
        signal?.addEventListener("abort", cancel, { once: true });
        try { await task.promise; signal?.throwIfAborted(); }
        finally { signal?.removeEventListener("abort", cancel); }
      };
      const original = page.getViewport({ scale: 1 });
      const [edge, jpeg] = {
        low: [fastOverview ? 768 : 1120, 0.72],
        medium: [fastOverview ? 896 : 1440, 0.8],
        high: [1920, 0.9],
      }[quality];
      const longest = Math.max(original.width, original.height);
      const viewport = page.getViewport({ scale: (ocrOnly ? Math.max(edge, 1440) : edge) / longest });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const maskMargins = (target, size, offsetX = 0, offsetY = 0, rows = margins) => {
        if (!rows.length) return;
        const ctx = target.getContext("2d");
        ctx.fillStyle = "white";
        for (const row of rows) {
          ctx.fillRect(row.x * size.width - offsetX, row.y * size.height - offsetY,
            row.w * size.width, row.h * size.height);
        }
      };
      try {
        await draw({ canvasContext: canvas.getContext("2d"), viewport });
        if (ocrOnly) {
          const ocrUrl = canvas.toDataURL("image/jpeg", 0.78);
          return { ocrUrl, url: ocrUrl, details: [], regions: [] };
        }
        maskMargins(canvas, viewport);
        const overview = labelScanParagraphs(canvas, jpeg, fastOverview);
        const details = [];
        if (includeDetails && (!fastOverview || quality === "high") && (overview.smallPrint || longest > 1200)) {
          // Render again from the PDF so enlarging a region recovers source detail.
          // Adjacent tiles overlap, keeping labels and text on boundaries legible.
          const full = page.getViewport({ scale: Math.min(4096 / longest, Math.max(2, edge * 1.8 / longest)) });
          const tile = document.createElement("canvas");
          const side = 1344;
          try {
            for (let y = 0; y < full.height; y += side - 48) {
              for (let x = 0; x < full.width; x += side - 48) {
                tile.width = Math.min(side, Math.ceil(full.width - x));
                tile.height = Math.min(side, Math.ceil(full.height - y));
                await draw({ canvasContext: tile.getContext("2d"), viewport: full,
                  transform: [1, 0, 0, 1, -x, -y] });
                maskMargins(tile, full, x, y, [...margins, ...overview.scanMargins]);
                details.push(tile.toDataURL("image/jpeg", Math.max(jpeg, 0.8)));
                if (x + side >= full.width) break;
              }
              if (y + side >= full.height) break;
            }
          } finally { tile.width = tile.height = 0; }
        }
        return { ...overview, details };
      } finally {
        canvas.width = canvas.height = 0;
        cleanupPageIfIdle(i, page);
      }
    },
    load: async () => {
      const page = await pdf.getPage(i + 1);
      const natural = page.getViewport({ scale: 1 });
      pageShell ??= createPageShell(viewport);
      return {
        ...pageShell,
        viewport: { width: natural.width, height: natural.height },
        onZoom: ({ doc, scale }) => render(page, doc, scale, () => retainPage(i), () => releasePage(i, page)),
      };
    },
    createDocument: async () => {
      let pending = textDocumentCache.get(i);
      if (pending) textDocumentCache.delete(i);
      else pending = pdf.getPage(i + 1).then(async (page) => {
        try {
          return await createPageTextDocument(page, i + 1);
        } finally {
          cleanupPageIfIdle(i, page);
        }
      });
      textDocumentCache.set(i, pending);
      if (textDocumentCache.size > maxTextDocuments) textDocumentCache.delete(textDocumentCache.keys().next().value);
      try {
        return (await pending).cloneNode(true);
      } catch (error) {
        if (textDocumentCache.get(i) === pending) textDocumentCache.delete(i);
        throw error;
      }
    },
    size: 1000,
  }));

  // Rendition
  book.rendition.spread = "auto";
  book.rendition.viewport = { width: viewport.width, height: viewport.height };

  // Page list
  book.pageList = Array.from({ length: numPages }, (_, i) => ({
    label: `${i + 1}`,
    href: JSON.stringify(i),
  }));

  // Navigation
  book.isExternal = (uri) => /^\w+:/i.test(uri);
  book.resolveHref = async (href) => {
    try {
      const parsed = JSON.parse(href);
      if (typeof parsed === "number") return { index: parsed };
      const dest = typeof parsed === "string" ? await pdf.getDestination(parsed) : parsed;
      const index = await pdf.getPageIndex(dest[0]);
      return { index };
    } catch {
      return { index: 0 };
    }
  };
  book.splitTOCHref = async (href) => {
    if (!href) return [null, null];
    try {
      const parsed = JSON.parse(href);
      if (typeof parsed === "number") return [parsed, null];
      const dest = typeof parsed === "string" ? await pdf.getDestination(parsed) : parsed;
      const index = await pdf.getPageIndex(dest[0]);
      return [index, null];
    } catch {
      return [null, null];
    }
  };
  book.getTOCFragment = (doc) => doc.documentElement;
  book.getCover = async () => renderPageAsBlob(await pdf.getPage(1));
  book.destroy = () => {
    if (pageShell) URL.revokeObjectURL(pageShell.src);
    pageShell = undefined;
    textDocumentCache.clear();
    return pdf.destroy();
  };

  return book;
}
