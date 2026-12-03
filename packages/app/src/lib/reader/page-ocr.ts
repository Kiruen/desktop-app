import { logTurn } from "@app/core/storyteller";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { fetch as nativeFetch } from "@tauri-apps/plugin-http";
import { createChatModel, NARRATION_CONTEXT, ollamaRequest, resolveActiveEndpoint } from "@app/core/ai";
import { useSettingsStore } from "@/stores/settings-store";
export interface Box {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Job {
  book: string;
  page: number;
  engine: string;
  source: string;
  grid: number;
  absorb: boolean;
  at: number;
  ms: number;
  state: "text" | "done" | "error";
  lines: Box[];
  error?: string;
}
export const useOcrOptions = create<{
  enabled: boolean;
  engine: "service" | "llm";
  url: string;
  grid: number;
  absorb: boolean;
  delay: number;
  set: (
    v: Partial<{
      enabled: boolean;
      engine: "service" | "llm";
      url: string;
      grid: number;
      absorb: boolean;
      delay: number;
    }>,
  ) => void;
}>()(
  persist(
    (set) => ({
      enabled: false,
      engine: "service",
      url: "http://127.0.0.1:5088/ocr",
      grid: 2,
      absorb: true,
      delay: 1800,
      set: (v) => set(v),
    }),
    { name: "background-ocr-options" },
  ),
);
const database = new Promise<IDBDatabase>((resolve, reject) => {
  const r = indexedDB.open("pdf-page-ocr", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("pages");
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
async function access(method: "put" | "delete" | "getAll", key = "", job?: Job) {
  const db = await database;
  return new Promise<Job[]>((resolve, reject) => {
    const tx = db.transaction("pages", method === "getAll" ? "readonly" : "readwrite");
    const store = tx.objectStore("pages");
    const request =
      method === "put"
        ? store.put(job, key)
        : method === "delete"
          ? store.delete(key)
          : store.getAll();
    tx.oncomplete = () => resolve(method === "getAll" ? (request.result as Job[]) : []);
    tx.onerror = () => reject(tx.error);
  });
}
export const useOcrJobs = create<{ jobs: Record<string, Job>; ready: boolean; status: string }>(
  () => ({ jobs: {}, ready: false, status: "" }),
);
export const ocrKey = (book: string, page: number) => JSON.stringify([book, page]);
void access("getAll")
  .then((rows) =>
    useOcrJobs.setState({
      ready: true,
      jobs: Object.fromEntries(rows.map((r) => [ocrKey(r.book, r.page), r])),
    }),
  )
  .catch((e) => useOcrJobs.setState({ status: String(e) }));
export async function record(job: Job) {
  const key = ocrKey(job.book, job.page);
  await access("put", key, job);
  useOcrJobs.setState((s) => ({ jobs: { ...s.jobs, [key]: job } }));
}
export async function forget(key: string) {
  await access("delete", key);
  useOcrJobs.setState((s) => {
    const jobs = { ...s.jobs };
    delete jobs[key];
    return { jobs };
  });
}
export async function recognize(
  image: string,
  signal: AbortSignal,
  book: string,
  page: number,
): Promise<Box[]> {
  const opts = useOcrOptions.getState();
  const bitmap = await createImageBitmap(await (await fetch(image)).blob());
  const width = bitmap.width,
    height = bitmap.height;
  bitmap.close();
  let boxes: Box[];
  if (opts.engine === "service") {
    const r = await nativeFetch(opts.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({
        request_id: crypto.randomUUID(),
        image_base64: image.split(",")[1],
        grid_size: opts.grid,
        enable_absorption: opts.absorb,
      }),
    });
    if (!r.ok) throw Error("OCR HTTP " + r.status);
    const data = await r.json();
    if (!data.success) throw Error(data.error || "识别失败");
    boxes = data.items.map(
      (i: {
        text: string;
        location: { left: number; right: number; top: number; bottom: number };
      }) => ({
        text: i.text,
        x: i.location.left / width,
        y: i.location.top / height,
        w: (i.location.right - i.location.left) / width,
        h: (i.location.bottom - i.location.top) / height,
      }),
    );
  } else {
    const started = Date.now();
    let raw = "",
      failure: string | undefined;
    const instruction =
      "Transcribe each visible line verbatim. Output only a JSON array of {text,x,y,w,h}. Use normalized 0–1 page coordinates from top left.";
    try {
      const config = useSettingsStore.getState().aiConfig;
      const { endpoint, model: modelName } = resolveActiveEndpoint(config);
      if (endpoint.provider === "ollama" && !endpoint.useExactRequestUrl) {
        const response = await ollamaRequest(endpoint, "chat", {
          model: modelName, stream: false, think: false, keep_alive: -1,
          options: { num_ctx: NARRATION_CONTEXT, num_predict: 3500, temperature: 0 },
          messages: [{ role: "user", content: instruction, images: [image.slice(image.indexOf(",") + 1)] }],
        }, signal);
        raw = (await response.json()).message.content;
      } else {
        const model = await createChatModel(config, {
          deepThinking: false, streaming: false, maxTokens: 3500, temperature: 0,
        });
        const result = await model.invoke([{ role: "user", content: [
          { type: "text", text: instruction },
          { type: "image_url", image_url: { url: image } },
        ] }], { signal });
        raw = String(result.content);
      }
      const rows: Array<Box & { bbox_2d?: number[]; text_content?: string }> =
        JSON.parse(raw.slice(raw.indexOf("["), raw.lastIndexOf("]") + 1));
      boxes = rows.map((row) => {
        if (!Array.isArray(row.bbox_2d)) return row;
        const [left, top, right, bottom] = row.bbox_2d;
        return {
          text: row.text_content ?? row.text,
          x: left / 1000,
          y: top / 1000,
          w: (right - left) / 1000,
          h: (bottom - top) / 1000,
        };
      });
    } catch (e) {
      failure = String(e);
      throw e;
    } finally {
      void logTurn({
        at: started,
        book,
        page: String(page),
        kind: "OCR",
        model: useSettingsStore.getState().aiConfig.activeModel,
        system: "",
        input: instruction,
        output: raw,
        error: failure,
        ms: Date.now() - started,
        images: [image],
      });
    }
  }
  if (
    !Array.isArray(boxes) ||
    boxes.some(
      (b) =>
        typeof b.text !== "string" ||
        ![b.x, b.y, b.w, b.h].every(Number.isFinite) ||
        b.x < 0 ||
        b.y < 0 ||
        b.w <= 0 ||
        b.h <= 0 ||
        b.x + b.w > 1.01 ||
        b.y + b.h > 1.01,
    )
  )
    throw Error("引擎返回了无效坐标");
  return boxes;
}
