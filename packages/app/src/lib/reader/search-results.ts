export interface SearchHit {
  section: string; page?: number; ordinal?: number; cfi?: string;
  excerpt: { pre: string; match: string; post: string };
}

export function pageHits(text: string, query: string, page: number): SearchHit[] {
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").trim().replace(/\s+/g,"\\s+");
  if (!escaped) return [];
  const regex = new RegExp(escaped, "giu");
  return Array.from(text.matchAll(regex), (m, ordinal) => ({
    page, ordinal, section: String(page+1),
    excerpt: { pre: text.slice(Math.max(0,m.index!-64),m.index), match:m[0], post:text.slice(m.index!+m[0].length,m.index!+m[0].length+64) },
  }));
}

export function revealPdfHit(doc: Document, hit: SearchHit) {
  const fragments = Array.from(doc.querySelectorAll(".textLayer span:not(:has(span)), [data-ocr-line]"))
    .flatMap(el => Array.from(el.childNodes).filter(n => n.nodeType === 3));
  if (!fragments.length) return false;
  const chars: { node: Node; offset: number }[] = [];
  let source = "";
  for (const node of fragments) {
    const value = node.textContent ?? "";
    for (let offset=0;offset<value.length;offset++) {
      if (/\s/.test(value[offset])) continue;
      source += value[offset]; chars.push({node,offset});
    }
  }
  const phrase = hit.excerpt.match.replace(/\s/g,"");
  if (!phrase) return false;
  let pos = -1;
  // Match the occurrence within this page even when PDF.js split it into several spans.
  const lowered = source.toLowerCase(), needle = phrase.toLowerCase();
  for (let n=0;n<=(hit.ordinal ?? 0);n++) {
    pos=lowered.indexOf(needle,pos<0?0:pos+needle.length);
    if (pos<0) return false;
  }
  if (pos<0) return false;
  const first=chars[pos],last=chars[pos+needle.length-1];
  if (!first || !last) return false;
  const range=doc.createRange(); range.setStart(first.node,first.offset); range.setEnd(last.node,last.offset+1);
  const win=doc.defaultView as (Window & typeof globalThis) | null;
  if (!win) return false;
  if (!doc.querySelector("style[data-search-hit]")) {
    const style=doc.createElement("style"); style.dataset.searchHit="";
    style.textContent="::highlight(reader-match){background-color:#ffbf47;color:#181818}"; doc.head.append(style);
  }
  win.CSS.highlights.set("reader-match",new win.Highlight(range));
  first.node.parentElement?.scrollIntoView({block:"nearest",inline:"nearest"});
  return true;
}
