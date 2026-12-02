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
export function relatedEvidence(current: string, candidates: PageEvidence[]) {
  const tokenize = (value: string) => {
    const tokens = new Set<string>();
    for (const [word] of value.toLowerCase().matchAll(/[a-z][a-z0-9_-]{2,}|[\u3400-\u9fff]{2,}/g)) {
      if (/^[a-z]/.test(word)) {
        if (!["the", "that", "with", "and", "for", "this", "from"].includes(word)) tokens.add(word);
      } else for (let i = 0; i < word.length - 1; i++) tokens.add(word.slice(i, i + 2));
    }
    return tokens;
  };
  const topic = tokenize(current);
  let best: PageEvidence | undefined,
    score = 1;
  for (const item of candidates) {
    for (const sentence of item.text.split(/[。！？!?\n]|(?<=\.)\s+/)) {
      const line = sentence.trim();
      if (line.length < 4 || line.length > 200) continue;
      const matches = [...tokenize(line)].filter((t) => topic.has(t)).length;
      if (matches > score) {
        score = matches;
        best = { page: item.page, text: line.slice(0, 140) };
      }
    }
  }
  return best;
}

// An aside is spoken after the current-page segments and has no highlight on this page.
export function referenceAsides(
  recall: PageEvidence | undefined,
  teaser: PageEvidence | undefined,
  chinese: boolean,
) {
  const asides: string[] = [];
  if (recall && recall.text.length <= 75) {
    asides.push(
      chinese
        ? `还记得第${recall.page}页那句话吗？“${recall.text}。”`
        : `Remember the passage on page ${recall.page}: “${recall.text}”.`,
    );
  }
  if (teaser) {
    const task = teaser.text.match(
      /^(?:实验|练习|实践|动手操作|Lab|Exercise)\s*[：:]\s*(.{3,58})$/i,
    )?.[1];
    // Transform a stated possibility into a question, without promising an exercise.
    const possibility = teaser.text.match(/^(.{2,18}?)(?:也可以|可以|能够|能)(.{2,24})$/);
    const subject = teaser.text.match(/^([^，,：:。！？!?]{3,30})[：:]/)?.[1];
    if (task)
      asides.push(
        chinese
          ? `等到第${teaser.page}页，就轮到你动手了：${task}。`
          : `On page ${teaser.page}, you get to try this: ${task}.`,
      );
    else if (chinese && possibility)
      asides.push(`${possibility[1]}还能${possibility[2]}吗？这个问题留到第${teaser.page}页。`);
    else if (subject)
      asides.push(
        chinese
          ? `那${subject}又是怎么回事？翻到第${teaser.page}页时再说。`
          : `What about ${subject}? We will return to it on page ${teaser.page}.`,
      );
    else
      asides.push(
        chinese
          ? `先记住这一点，第${teaser.page}页还会谈到它。`
          : `This idea comes up again on page ${teaser.page}.`,
      );
  }
  return asides;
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
