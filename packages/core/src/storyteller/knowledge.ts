export interface KnowledgeNote {
  title: string;
  text: string;
  url: string;
}
export interface KnowledgeProvider {
  search(term: string, signal: AbortSignal): Promise<KnowledgeNote[]>;
}
const glossary = [
  {
    terms: ["jvm", "虚拟机", "字节码", "bytecode"],
    title: "JVM · 字节码",
    text: "Java 类文件保存 JVM 指令。运行时由虚拟机解释或编译这些指令。",
    url: "https://docs.oracle.com/javase/specs/jvms/se21/html/jvms-2.html",
  },
  {
    terms: ["垃圾回收", "gc", "garbage collection"],
    title: "GC · 垃圾回收",
    text: "垃圾回收器负责回收不再可达的对象所占的堆空间。",
    url: "https://docs.oracle.com/en/java/javase/21/gctuning/",
  },
  {
    terms: ["imagenet", "图像识别", "计算机视觉"],
    title: "ImageNet",
    text: "ImageNet 按 WordNet 的词义类别组织图像，供视觉识别研究使用。",
    url: "https://www.image-net.org/",
  },
];
export const localGlossary: KnowledgeProvider = {
  async search(term) {
    const key = term.trim().toLowerCase();
    return key
      ? glossary.filter((entry) =>
          entry.terms.some((alias) => alias.includes(key) || key.includes(alias)),
        )
      : [];
  },
};
export const wikipediaNotes: KnowledgeProvider = {
  async search(term, signal) {
    const query = term.trim().slice(0, 120);
    if (!query) return [];
    const host = /[\u3400-\u9fff]/.test(query) ? "zh.wikipedia.org" : "en.wikipedia.org";
    const url = new URL("https://" + host + "/w/api.php");
    url.search = new URLSearchParams({
      action: "query",
      format: "json",
      origin: "*",
      generator: "search",
      gsrsearch: query,
      gsrlimit: "3",
      prop: "extracts",
      exintro: "1",
      explaintext: "1",
      exsentences: "2",
    }).toString();
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const data = await response.json();
    if (data.error) throw new Error(data.error.info);
    const pages = Object.values(data.query?.pages ?? {}) as Array<{
      pageid: number;
      title: string;
      extract?: string;
    }>;
    return pages.map((p) => ({
      title: p.title,
      text: (p.extract || "").slice(0, 520),
      url: "https://" + host + "/?curid=" + p.pageid,
    }));
  },
};
