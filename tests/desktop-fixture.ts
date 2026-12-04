import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Page } from "@playwright/test";
import { makePdf, secondPage, thirdPage } from "./pdf-fixture";

const root = "/app-data";
const fixturePath = "/fixtures/sample.pdf";

export const spokenStory = "The silver key unlocks a surprising mystery.";
export const summary = "The clockmaker discovered a mysterious key.";

interface CommandArgs {
  options?: { directory?: boolean };
  path?: string;
  paths?: string[];
  fromPath?: string;
  toPath?: string;
  content?: string;
  data?: number[] | { [index: string]: number };
  db?: string;
  query?: string;
  values?: Array<string | number | null>;
  body?: number[];
  bodyText?: string;
  base64?: string;
  url?: string;
}

interface ImportFixture {
  files?: Record<string, Buffer>;
  folders?: string[];
  deniedFolder?: string;
  choose: (directory: boolean) => string | string[] | null;
}

export async function installDesktopFixture(page: Page, options: { imports?: ImportFixture; storyteller?: boolean; live?: boolean; inputMode?: "image" | "smart" | "text"; prefetch?: boolean; double?: boolean; pdfPath?: string; personaPrompt?: string; gpuSpeech?: boolean | { rate: number; voice?: string }; storyArchiveFixture?: unknown; storyOcr?: () => Promise<unknown>; storyChunkDelayMs?: number; speechStartDelayMs?: number; storyNarration?: string } = {}) {
  const files = new Map<string, Buffer>([[fixturePath, options.pdfPath ? readFileSync(options.pdfPath) : makePdf()]]);
  const directories = new Set<string>(["/", root, "/fixtures"]);
  for (const [path, buffer] of Object.entries(options.imports?.files ?? {})) files.set(path, buffer);
  for (const folder of options.imports?.folders ?? []) directories.add(folder);
  const databases = new Map<string, DatabaseSync>();
  const unknownCommands: string[] = [];
  const storyRequests: unknown[] = [];

  const aiBaseUrl = options.live ? process.env.OLLAMA_TEST_URL! : "http://127.0.0.1:9876";
  const model = options.live ? process.env.OLLAMA_TEST_MODEL || "qwen3.5:9b" : "fixture-model";
  const aiConfig = {
      endpoints: [{
        id: "fixture",
        name: "Test LLM",
        provider: options.live ? "ollama" : "openai",
        apiKey: "fixture-key",
        baseUrl: aiBaseUrl,
        useExactRequestUrl: false,
        models: [model],
        modelsFetched: true,
      }],
      activeEndpointId: "fixture",
      activeModel: options.storyteller ? model : "",
      temperature: 0.7,
      maxTokens: 512,
      slidingWindowSize: 6,
      thinkingEnabled: false,
    };
  files.set(root + "/app-store/settings.json", Buffer.from(JSON.stringify({
    aiConfig,
    readSettings: {
      fontSize: 16,
      lineHeight: 1.6,
      fontTheme: "system",
      useBookFonts: true,
      viewMode: "paginated",
      paginatedLayout: options.double ? "double" : "single",
      fixedLayoutZoom: 1,
      pageMargin: 40,
      paragraphSpacing: 16,
      justifyBodyText: true,
      showTopTitleProgress: true,
      showBottomTimeBattery: true,
      volumeButtonsPageTurn: false,
      smoothReading: false,
      defaultHighlightColor: "yellow",
      followSystemFontScale: false,
    },
  })));
  if (options.storyteller) {
    files.set(root + "/app-store/storyteller.json", Buffer.from(JSON.stringify({
      settings: { ...(options.personaPrompt ? { persona: "custom", customPersonaPrompt: options.personaPrompt } : {}), pageInputMode: options.inputMode || "text", foreshadowing: "off", prefetchNextPage: options.prefetch || false, preferDoublePageSpread: Boolean(options.double), pageTurnDelayMs: 2500 },
    })));
  }

  if (options.storyArchiveFixture) files.set(root+"/app-store/storyteller.json",Buffer.from(JSON.stringify(options.storyArchiveFixture)));
  if(options.gpuSpeech) {
    const voice = typeof options.gpuSpeech === "object" ? options.gpuSpeech.voice : undefined;
    files.set(root+"/app-store/tts.json",Buffer.from(JSON.stringify({config:{
      engine:"openai-compatible",activeProfileId:"lan-kokoro",rate:typeof options.gpuSpeech === "object" ? options.gpuSpeech.rate : 1,
      ...(voice ? {profiles: [{id: "lan-kokoro", provider: "openai-compatible", voice}]} : {}),
    }})));
    await page.exposeFunction("__fixtureGpu",async (data:number[])=>{
      if (voice && JSON.parse(Buffer.from(data).toString("utf8")).voice !== voice) {
        throw Error("Unexpected GPU speech voice");
      }
      const response=await fetch("http://192.168.0.137:8880/v1/audio/speech",{
        method:"POST",headers:{"content-type":"application/json"},body:Buffer.from(data),
      });
      if(!response.ok) throw Error("GPU speech "+response.status);
      return Buffer.from(await response.arrayBuffer()).toString("base64");
    });
    await page.addInitScript(()=>{
      (window as any).__gpuPlayback=[];
      const start=AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start=function(...args){
        if(this.buffer) (window as any).__gpuPlayback.push([this.buffer.duration,this.buffer.sampleRate]);
        start.apply(this,args);
      };
    });
  }
  const read = (name: string) => {
    const buffer = files.get(name);
    if (!buffer) throw new Error("Fixture file does not exist: " + name);
    return buffer;
  };
  const db = (name: string) => {
    let database = databases.get(name);
    if (!database) {
      database = new DatabaseSync(":memory:");
      databases.set(name, database);
    }
    return database;
  };

  await page.route("**/__fixture_assets__/**", async (route) => {
    const url = new URL(route.request().url());
    const path = decodeURIComponent(url.pathname.slice("/__fixture_assets__/".length));
    const buffer = files.get(path);
    if (!buffer) return route.fulfill({ status: 404 });
    const range = route.request().headers().range?.match(/^bytes=(\d+)-(\d*)$/);
    const headers = { "Accept-Ranges": "bytes", "Content-Type": path.endsWith(".pdf") ? "application/pdf" : "image/png" };
    if (!range) return route.fulfill({ status: 200, body: buffer, headers });
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), buffer.length - 1) : buffer.length - 1;
    if (start > end) return route.fulfill({ status: 416, headers: { "Content-Range": "bytes */" + buffer.length } });
    return route.fulfill({
      status: 206,
      body: buffer.subarray(start, end + 1),
      headers: { ...headers, "Content-Range": "bytes " + start + "-" + end + "/" + buffer.length },
    });
  });

  // A PDF with base-14 Helvetica can use a standard-font fallback. Keep the browser
  // suite network-isolated so a CDN outage cannot affect its result.
  await page.route("https://**/*", (route) => route.abort());
  const liveRequests = new Map<string, AbortController>();
  if (options.live) {
    await page.exposeFunction("__liveOllama", async (
      request: { url: string; method: string; body?: number[]; bodyText?: string; requestId: string }, channel: number,
    ) => {
      const url = new URL(request.url);
      if (url.origin !== new URL(aiBaseUrl).origin ||
          !["/api/chat", "/api/ps", "/api/tags", "/api/generate", "/v1/chat/completions"].includes(url.pathname)) {
        throw new Error("Unexpected model URL " + url);
      }
      const controller = new AbortController();
      liveRequests.set(request.requestId, controller);
      let index = 0;
      const emit = async (message: unknown) => page.evaluate(([id, event]) => {
        (window as any).__fixtureChannel(id, event);
      }, [channel, { index: index++, message }] as const);
      try {
        const body = request.bodyText ?? (request.body ? Buffer.from(request.body).toString("utf8") : undefined);
        if (url.pathname === "/api/chat" && body) storyRequests.push(JSON.parse(body));
        const response = await fetch(url, { method: request.method, body, headers: { "content-type": "application/json" }, signal: controller.signal });
        await emit({ event: "start", data: { status: response.status, statusText: response.statusText, headers: [...response.headers] } });
        for await (const chunk of response.body!) await emit({ event: "chunk", data: [...chunk] });
        await emit({ event: "end" });
      } finally { liveRequests.delete(request.requestId); }
    });
  }
  if (process.env.READER_TEST_OCR) await page.exposeFunction("__fixtureOcr", async (data:number[])=>{
    const response=await fetch("http://127.0.0.1:5088/ocr",{method:"POST",headers:{"Content-Type":"application/json"},body:Buffer.from(data)});
    if(!response.ok)throw Error("Live OCR "+response.status);
    return response.text();
  });
  await page.exposeFunction("__desktopFixtureInvoke", (
    command: string,
    args: CommandArgs | number[] = {},
    rawPath?: string,
    rawOptions?: string,
  ) => {
    const params = Array.isArray(args) ? {} : args;
    const path = rawPath ? decodeURIComponent(rawPath) : params.path ?? "";
    const values = params.values ?? [];

    switch (command) {
      case "reading_codex": {
        const prompt=String((params as {prompt?:string}).prompt ?? "");
        if (prompt.includes("规划有价值")) {
          if(prompt.includes("clockmaker")) return JSON.stringify({reason:"The key drives the story",steps:[
            {action:"excerpt",evidence:"silver key",reason:"Keep the clue"},
            {action:"folder",evidence:"fictional evidence",reason:"invalid action"}]});
          return JSON.stringify({reason:"No further context necessary",steps:[]});
        }
        return "Grounded note";
      }
      case "reading_artifact": return "fixture-artifact";
      case "recognize_story_lines":
        if (options.storyOcr) return options.storyOcr();
        return options.pdfPath && options.pdfPath === process.env.STORY_SCAN_PDF && process.env.STORY_OCR_RESULT
          ? JSON.parse(readFileSync(process.env.STORY_OCR_RESULT, "utf8")) : [];
      case "cancel_local_http":
        liveRequests.get((params as {requestId: string}).requestId)?.abort();
        return;
      case "plugin:path|resolve_directory":
        return root;
      case "plugin:path|join":
      case "plugin:path|resolve":
        return posix.join(...(params.paths ?? []));
      case "plugin:path|basename":
        return posix.basename(path);
      case "plugin:path|dirname":
        return posix.dirname(path);
      case "plugin:dialog|save": return "/fixtures/edited.pdf";
      case "plugin:dialog|open":
        return options.imports ? options.imports.choose(Boolean(params.options?.directory)) : [fixturePath];
      case "plugin:fs|exists":
        return files.has(path) || directories.has(path);
      case "plugin:fs|mkdir":
        directories.add(path);
        return null;
      case "plugin:fs|read_file":
        return [...read(path)];
      case "plugin:fs|read_text_file":
        return [...read(path)];
      case "plugin:fs|write_text_file":
        files.set(path, Buffer.from(Array.isArray(args) ? args : params.content ?? ""));
        return null;
      case "plugin:fs|write_file": {
        const bytes = typeof params.base64 === "string" ? Buffer.from(params.base64, "base64") :
          Buffer.from(Array.isArray(args) ? args : Object.values(params.data ?? {}));
        const append = rawOptions && rawOptions !== "undefined" && JSON.parse(rawOptions).append;
        files.set(path, append ? Buffer.concat([files.get(path) ?? Buffer.alloc(0), bytes]) : bytes);
        return null;
      }
      case "plugin:fs|copy_file":
        files.set(params.toPath!, Buffer.from(read(params.fromPath!)));
        return null;
      case "plugin:fs|remove":
        files.delete(path);
        if (directories.delete(path)) {
          for (const file of files.keys()) if (file.startsWith(path + "/")) files.delete(file);
          for (const dir of directories) if (dir.startsWith(path + "/")) directories.delete(dir);
        }
        return null;
      case "plugin:fs|read_dir":
        if (options.imports?.deniedFolder === path) throw new Error("Permission denied");
        return [...files.keys(), ...directories].filter(name => name !== path && posix.dirname(name) === path).map(name => ({
          name: posix.basename(name), isFile: files.has(name), isDirectory: directories.has(name), isSymlink: false,
        }));
      case "plugin:sql|load":
        db(params.db!);
        return params.db;
      case "plugin:sql|select":
        return db(params.db!).prepare(params.query!).all(...values);
      case "plugin:sql|execute": {
        const database = db(params.db!);
        if (values.length === 0) {
          database.exec(params.query!);
          return [0, 0];
        }
        const result = database.prepare(params.query!).run(...values);
        return [Number(result.changes), Number(result.lastInsertRowid)];
      }
      case "plugin:sql|close":
        return true;
      case "sync_hash_file":
        return createHash("sha256").update(read(path)).digest("hex");
      case "local_http_fetch": {
        const url = new URL(params.url!);
        if (url.origin !== aiBaseUrl || url.pathname !== "/v1/chat/completions") {
          throw new Error("Unexpected fixture model request: " + url);
        }
        const body = JSON.parse(params.bodyText ?? Buffer.from(params.body ?? []).toString("utf8"));
        storyRequests.push(body);
        const source = JSON.stringify(body.messages.at(-1)?.content);
        const narration = options.storyNarration ?? (source.includes(thirdPage) ? thirdPage : source.includes(secondPage) ? secondPage : spokenStory);
        const chunk = (delta: Record<string, string>, reason: string | null) =>
          "data: " + JSON.stringify({
            id: "fixture-completion",
            object: "chat.completion.chunk",
            model: "fixture-model",
            choices: [{ index: 0, delta, finish_reason: reason }],
          }) + "\n\n";
        return {
          status: 200,
          chunks: [
            chunk({ content: narration.slice(0, 14) }, null),
            chunk({ content: narration.slice(14) + "\n" }, null),
            chunk({ content: "---SUMMARY---\n" + summary + "\n---HOOK---\nThe lock is nearby." }, null) +
              chunk({}, "stop") + "data: [DONE]\n\n",
          ],
        };
      }
      case "plugin:event|listen":
        return 1;
      case "plugin:event|unlisten":
      case "plugin:app|set_app_theme":
      case "plugin:window|set_title":
      case "plugin:window|show":
      case "plugin:updater|check":
        return null;
      case "vector_get_stats":
        return [0, 0];
      case "plugin:window|is_maximized":
      case "plugin:window|is_fullscreen":
        return false;
      case "plugin:app|version":
        return "0.1.0";
      case "plugin:app|name":
        return "PDF Reader";
      default:
        unknownCommands.push(command);
        throw new Error("Unexpected desktop fixture command: " + command);
    }
  });

  await page.addInitScript(({ realSpeech, storyChunkDelayMs, speechStartDelayMs }) => {
    const fixture = window as typeof window & {
      __desktopFixtureInvoke: (command: string, args: unknown, path?: string, rawOptions?: string) => Promise<any>;
      __fixtureSpeech: { utterances: string[]; controls: string[] };
    };
    localStorage.setItem("app-reader-toolbar-pinned", "true");
    localStorage.setItem("app-reader-tour-seen", "true");
    let callbackId = 0;
    const callbacks = new Map<number, (result: unknown) => void>();
    (window as any).__fixtureChannel = (id: number, event: unknown) => callbacks.get(id)?.(event);
    const transformCallback = (callback: (result: unknown) => void, once = false) => {
      const id = ++callbackId;
      callbacks.set(id, (value) => {
        if (once) callbacks.delete(id);
        callback(value);
      });
      return id;
    };
    Object.defineProperty(window, "__TAURI_EVENT_PLUGIN_INTERNALS__", {
      value: { unregisterListener() {} },
    });
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        transformCallback,
        unregisterCallback: (id: number) => callbacks.delete(id),
        convertFileSrc: (path: string) => location.origin + "/__fixture_assets__/" + encodeURIComponent(path),
        async invoke(command: string, args: unknown = {}, options?: { headers?: HeadersInit }) {
          const headers = new Headers(options?.headers);
          // Playwright transports each numeric array item separately. Actual Tauri uses a binary IPC body.
          if (command === "plugin:fs|write_file" && args instanceof Uint8Array) {
            let binary = "";
            for (let i = 0; i < args.length; i += 8192) binary += String.fromCharCode(...args.subarray(i, i + 8192));
            return fixture.__desktopFixtureInvoke(command, { base64: btoa(binary) },
              headers.get("path") ?? undefined, headers.get("options") ?? undefined);
          }
          const payload = args instanceof Uint8Array ? [...args] : args;
          const gpu = window as any;
          if(command==="plugin:http|fetch" && gpu.__fixtureGpu && (payload as any).clientConfig.url==="http://192.168.0.137:8880/v1/audio/speech"){
            const rid=(gpu.__gpuRid ?? 1000)+1; gpu.__gpuRid=rid;
            (gpu.__gpuResults ??= {})[rid]=await gpu.__fixtureGpu((payload as any).clientConfig.data);
            return rid;
          }
          if(command==="plugin:http|fetch_send" && (payload as any).rid>=1000)return {status:200,statusText:"OK",url:"http://192.168.0.137:8880/v1/audio/speech",headers:[["content-type","audio/wav"]],rid:(payload as any).rid};
          if(command==="plugin:http|fetch_read_body" && (payload as any).rid>=1000){
            const b64=gpu.__gpuResults[(payload as any).rid];delete gpu.__gpuResults[(payload as any).rid];
            return b64 ? [...Uint8Array.from(atob(b64),c=>c.charCodeAt(0)),0] : [1];
          }
          if (command==="plugin:http|fetch" && (window as any).__fixtureOcr) {
            const cfg=(args as any).clientConfig;
            if(cfg.url!=="http://127.0.0.1:5088/ocr")throw Error("Unexpected OCR destination");
            (window as any).__fixtureOcrResponse=await (window as any).__fixtureOcr(cfg.data);return 91;
          }
          if(command==="plugin:http|fetch_send")return {status:200,statusText:"OK",url:"http://127.0.0.1:5088/ocr",headers:[],rid:92};
          if(command==="plugin:http|fetch_read_body"){
            const result=(window as any).__fixtureOcrResponse;(window as any).__fixtureOcrResponse="";
            return result?[...new TextEncoder().encode(result),0]:[1];
          }
          if(command.startsWith("plugin:http|fetch_cancel"))return;
          if (command === "local_http_fetch") {
            const source = payload as { onEvent: { toJSON(): string }; [key: string]: unknown };
            const { onEvent, ...request } = source;
            const id = Number(onEvent.toJSON().split(":").at(-1));
            if ((window as any).__liveOllama) return (window as any).__liveOllama(request, id);
            const result = await fixture.__desktopFixtureInvoke(command, request);
            callbacks.get(id)?.({ index: 0, message: { event: "start", data: {
              status: result.status, statusText: "Fixture", headers: [["content-type", "text/event-stream"]],
            } } });
            const chunks: string[] = storyChunkDelayMs ? result.chunks : [result.chunks.join("")];
            for (const [index, chunk] of chunks.entries()) {
              if (index > 0) await new Promise(resolve => setTimeout(resolve, storyChunkDelayMs));
              callbacks.get(id)?.({ index: index + 1, message: { event: "chunk", data: [...new TextEncoder().encode(chunk)] } });
            }
            callbacks.get(id)?.({ index: chunks.length + 1, message: { event: "end" } });
            callbacks.get(id)?.({ index: chunks.length + 2, end: true });
            return;
          }
          return fixture.__desktopFixtureInvoke(command, payload, headers.get("path") ?? undefined, headers.get("options") ?? undefined);
        },
      },
    });

    let current: SpeechSynthesisUtterance | null = null;
    let paused = false;
    const utterances: string[] = [];
    const controls: string[] = [];
    fixture.__fixtureSpeech = {
      utterances,
      controls,
    };
    if (realSpeech) {
      const original = window.speechSynthesis.speak.bind(window.speechSynthesis);
      window.speechSynthesis.speak = (utterance) => {
        utterance.addEventListener("start", () => utterances.push(utterance.text), { once: true });
        original(utterance);
      };
      return;
    }
    const speech = new EventTarget();
    Object.defineProperties(speech, {
      speaking: { get: () => current !== null },
      paused: { get: () => paused },
      pending: { get: () => false },
    });
    Object.assign(speech, {
      getVoices: () => [],
      speak(utterance: SpeechSynthesisUtterance) {
        current = utterance;
        setTimeout(() => {
          if (current !== utterance) return;
          utterances.push(utterance.text);
          utterance.dispatchEvent(new SpeechSynthesisEvent("start", { utterance }));
        }, speechStartDelayMs);
      },
      cancel() {
        controls.push("cancel");
        current = null;
        paused = false;
      },
      pause() {
        controls.push("pause");
        paused = true;
      },
      resume() {
        controls.push("resume");
        paused = false;
      },
    });
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: speech });
  }, {
    realSpeech: Boolean(options.live && process.env.OLLAMA_REAL_VOICE),
    storyChunkDelayMs: options.storyChunkDelayMs ?? 0,
    speechStartDelayMs: options.speechStartDelayMs ?? 0,
  });

  const cachedNarrations = async () => {
    return page.evaluate(async () => {
      const databases = await indexedDB.databases();
      if (!databases.some(entry => entry.name === "reading-model-turns")) return [];
      return new Promise<unknown[]>((resolve,reject) => {
        const request = indexedDB.open("reading-model-turns");
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains("pages")) { db.close(); resolve([]); return; }
          const result = db.transaction("pages").objectStore("pages").getAll();
          result.onsuccess = () => {db.close();resolve(result.result.map(row=>row.page));};
          result.onerror = () => {db.close();reject(result.error);};
        };
        request.onerror = () => reject(request.error);
      });
    });
  };
  return {
    narrationSettingsFile: () => read(root+"/app-store/storyteller.json").toString("utf8"),
    unknownCommands,
    storyRequests,
    cachedNarrations,
    filePaths: () => [...files.keys()],
    exportedPdf: () => files.get("/fixtures/edited.pdf"),
    settings: () => JSON.parse(read(root + "/app-store/storyteller.json").toString("utf8")).settings,
    savedNarrations: async () => (await cachedNarrations()).length,
    books() {
      return [...databases.values()].flatMap((database) => database.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'books'",
      ).get() ? database.prepare("SELECT * FROM books").all() : []);
    },
    dispose() {
      for (const request of liveRequests.values()) request.abort();
      for (const database of databases.values()) database.close();
    },
  };
}
