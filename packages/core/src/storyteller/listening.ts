export const listeningExperiments = [
  ["gloss", "术语随讲", "Term in plain words", "若本页定义了术语，首次出现时用半句话讲明白。"],
  ["cause", "因果接力", "Cause and effect", "若本页给出了因果，按原因、变化、结果串成一句。"],
  [
    "contrast",
    "辨清易混点",
    "Distinguish similar ideas",
    "若原文比较两个近似概念，点明它们的一处关键区别。",
  ],
  ["route", "步骤路标", "Spoken signposts", "若本页有多个步骤，用先、再、最后帮助听众跟上。"],
  [
    "retrieval",
    "随听自测",
    "Recall question",
    "若本页给出清晰答案，末尾用一个可由本页回答的短问题帮助回忆。",
  ],
] as const;
export type Experiment = (typeof listeningExperiments)[number][0];
export interface ListeningSettings {
  recall: number;
  teaser: number;
  experiments: Experiment[];
}
export const defaultListening: ListeningSettings = { recall: 3, teaser: 3, experiments: [] };
export function normalizeListening(input?: Partial<ListeningSettings>): ListeningSettings {
  const level = (n: unknown, d: number) =>
    typeof n === "number" && Number.isFinite(n) ? Math.max(0, Math.min(7, Math.round(n))) : d;
  return {
    recall: level(input?.recall, 3),
    teaser: level(input?.teaser, 3),
    experiments: listeningExperiments
      .filter(([id]) => Array.isArray(input?.experiments) && input.experiments.includes(id))
      .map(([id]) => id),
  };
}
// Seven eligible pages form one cycle. A higher level adds opportunities without removing earlier ones.
export function listeningDue(index: number, level: number, offset: number) {
  return (index * 3 + offset) % 7 < level;
}
export interface PageEvidence {
  page: number;
  text: string;
}
// Compare individual passages. Scattered words on a multi-topic page cannot establish a link.
const generalWords = /人工智能|机器学习|说到这里|我们知道|与此同时|换句话说|在这样的|事实上|这时候|的问题|的时候|这件事|这一点/g;
function anchors(value: string) {
  const tokens = new Set<string>();
  const normalized = value.toLowerCase().replace(generalWords, " ");
  for (const [word] of normalized.matchAll(/[a-z][a-z0-9_-]{2,}|[\u3400-\u9fff]{3,}/gu)) {
    if (/^[a-z]/.test(word)) {
      if (!/^(that|with|this|from|were|have|they|their|there|which|when|then|the|and|for|into|what|these|about)$/.test(word)) tokens.add(word);
    } else {
      for (let i = 0; i + 2 < word.length; i++) tokens.add(word.slice(i, i + 3));
    }
  }
  return tokens;
}
function sentences(text: string) {
  return text.split(/[。！？!?\n]|(?<=\.)\s+/u).map(s => s.trim()).filter(Boolean);
}
export function eligibleEvidence(page:number, candidates:PageEvidence[], history: Array<{narratedPage:number;sourcePage:number}> = []) {
  if (history.some(ref => Math.abs(page-ref.narratedPage) <= 2 && page !== ref.narratedPage)) return [];
  const used = new Set(history.filter(ref => Math.abs(page-ref.narratedPage) <= 30 && page !== ref.narratedPage).map(ref => ref.sourcePage));
  return candidates.filter(ref => !used.has(ref.page));
}
export function relatedEvidence(current: string, candidates: PageEvidence[]) {
  const passages = sentences(current).map(anchors);
  let best: (PageEvidence & { anchor: string }) | undefined;
  const originals = sentences(current);
  let bestScore = 0;
  for (const candidate of candidates) {
    for (const line of sentences(candidate.text)) {
      if (!readableEvidence(line) || line.length < 4 || line.length > 200) continue;
      const words = [...anchors(line)];
      for (let i = 0; i < passages.length; i++) {
        const shared = words.filter(word => passages[i].has(word)).length;
        if (shared < 2) continue;
        const score = shared / Math.sqrt(words.length * passages[i].size);
        if (score >= 0.11 && score > bestScore) {
          bestScore = score;
          best = { page: candidate.page, text: line, anchor: originals[i] };
        }
      }
    }
  }
  return best;
}
export function markedReference(raw:string, segments:string[], marker:"R"|"T", evidence?:PageEvidence) {
  if (!evidence) return [];
  const spoken = raw.split("---SUMMARY---")[0];
  const index = spoken.indexOf("["+marker+"]");
  if (index < 0) return [];
  const strip = (s:string) => s.replace(/\[[^\]]*\]/g,"").replace(/[^\p{L}\p{N}]/gu,"").toLowerCase();
  const after = strip(spoken.slice(index+3));
  const sentence = segments.findIndex(s => strip(s).length >= 3 && after.startsWith(strip(s)));
  if (sentence < 0 || !relatedEvidence(segments[sentence],[evidence])) return [];
  return [{ sentence, page:evidence.page, text:evidence.text, kind:marker==="R"?"recall" as const:"teaser" as const }];
}

/** Ignore broken ToUnicode glyphs when choosing verbatim passages. */
export function readableEvidence(text:string) {
  return Boolean(text.trim()) && !/[\uFFFD\u25A0\u25A1\u25AF\uE000-\uF8FF\x00-\x08]/u.test(text);
}

export function recallQuestion(text:string,chinese:boolean) {
  const line=text.split(/[。！？!?\n]/).find(part=>part.trim().length>=4)?.trim();
  if(!line)return "";
  if(!chinese)return "What was the main point of this passage?";
  const fact=line.match(/^(.{2,22}?)(?:留下|形成|产生|得到)(.{1,18})$/);
  if(fact)return `${fact[1]}后，会得到什么？`;
  const definition=line.match(/^(.{1,18}?)是(?:一种|一个|指)/);
  if(definition)return `回想一下，什么是${definition[1]}？`;
  return "回想一下，用自己的一句话，能把刚才的要点讲清楚吗？";
}
