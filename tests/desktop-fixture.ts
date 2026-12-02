import { createHash } from "node:crypto";
import { posix } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Page } from "@playwright/test";
import { makePdf } from "./pdf-fixture";

const root = "/app-data";
const fixturePath = "/fixtures/sample.pdf";
const aiBaseUrl = "http://127.0.0.1:9876";
export const spokenStory = "The silver key unlocks a surprising mystery.";
export const summary = "The clockmaker discovered a mysterious key.";

interface CommandArgs {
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
  url?: string;
}

export async function installDesktopFixture(page: Page, options: { storyteller?: boolean } = {}) {
  const files = new Map<string, Buffer>([[fixturePath, makePdf()]]);
  const directories = new Set<string>(["/", root, "/fixtures"]);
  const databases = new Map<string, DatabaseSync>();
  const unknownCommands: string[] = [];
  const storyRequests: unknown[] = [];

  const aiConfig = {
      endpoints: [{
        id: "fixture",
        name: "Test LLM",
        provider: "openai",
        apiKey: "fixture-key",
        baseUrl: aiBaseUrl,
        useExactRequestUrl: false,
        models: ["fixture-model"],
        modelsFetched: true,
      }],
      activeEndpointId: "fixture",
      activeModel: options.storyteller ? "fixture-model" : "",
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
      paginatedLayout: "single",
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
      settings: { prefetchNextPage: false, preferDoublePageSpread: false, pageTurnDelayMs: 2500 },
    })));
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
  await page.exposeFunction("__desktopFixtureInvoke", (
    command: string,
    args: CommandArgs | number[] = {},
    rawPath?: string,
  ) => {
    const params = Array.isArray(args) ? {} : args;
    const path = rawPath ? decodeURIComponent(rawPath) : params.path ?? "";
    const values = params.values ?? [];

    switch (command) {
      case "plugin:path|resolve_directory":
        return root;
      case "plugin:path|join":
      case "plugin:path|resolve":
        return posix.join(...(params.paths ?? []));
      case "plugin:path|basename":
        return posix.basename(path);
      case "plugin:path|dirname":
        return posix.dirname(path);
      case "plugin:dialog|open":
        return [fixturePath];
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
      case "plugin:fs|write_file":
        files.set(path, Buffer.from(Array.isArray(args) ? args : Object.values(params.data ?? {})));
        return null;
      case "plugin:fs|copy_file":
        files.set(params.toPath!, Buffer.from(read(params.fromPath!)));
        return null;
      case "plugin:fs|remove":
        files.delete(path);
        return null;
      case "plugin:fs|read_dir":
        return [...files.keys()].filter((name) => posix.dirname(name) === path).map((name) => ({
          name: posix.basename(name), isFile: true, isDirectory: false, isSymlink: false,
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
        storyRequests.push(JSON.parse(Buffer.from(params.body ?? []).toString("utf8")));
        const chunk = (delta: Record<string, string>, reason: string | null) =>
          "data: " + JSON.stringify({
            id: "fixture-completion",
            object: "chat.completion.chunk",
            model: "fixture-model",
            choices: [{ index: 0, delta, finish_reason: reason }],
          }) + "\n\n";
        return {
          status: 200,
          body: chunk({ content: spokenStory + "\n" }, null) +
            chunk({ content: "---SUMMARY---\n" + summary + "\n---HOOK---\nThe lock is nearby." }, null) +
            chunk({}, "stop") + "data: [DONE]\n\n",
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

  await page.addInitScript(() => {
    const fixture = window as typeof window & {
      __desktopFixtureInvoke: (command: string, args: unknown, path?: string) => Promise<any>;
      __fixtureSpeech: { utterances: string[]; controls: string[] };
    };
    localStorage.setItem("app-reader-tour-seen", "true");
    let callbackId = 0;
    const callbacks = new Map<number, (result: unknown) => void>();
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
          const payload = args instanceof Uint8Array ? [...args] : args;
          if (command === "local_http_fetch") {
            const source = payload as { onEvent: { toJSON(): string }; [key: string]: unknown };
            const { onEvent, ...request } = source;
            const id = Number(onEvent.toJSON().split(":").at(-1));
            const result = await fixture.__desktopFixtureInvoke(command, request);
            const events = [
              { event: "start", data: { status: result.status, statusText: "Fixture", headers: [["content-type", "text/event-stream"]] } },
              { event: "chunk", data: [...new TextEncoder().encode(result.body)] },
              { event: "end" },
            ];
            for (const [index, message] of events.entries()) callbacks.get(id)?.({ index, message });
            callbacks.get(id)?.({ index: events.length, end: true });
            return;
          }
          return fixture.__desktopFixtureInvoke(command, payload, headers.get("path") ?? undefined);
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
    const speech = new EventTarget();
    Object.defineProperties(speech, {
      speaking: { get: () => current !== null },
      paused: { get: () => paused },
      pending: { get: () => false },
    });
    Object.assign(speech, {
      getVoices: () => [],
      speak(utterance: SpeechSynthesisUtterance) {
        utterances.push(utterance.text);
        current = utterance;
        setTimeout(() => {
          if (current === utterance) utterance.dispatchEvent(new SpeechSynthesisEvent("start", { utterance }));
        }, 0);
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
  });

  return {
    unknownCommands,
    storyRequests,
    books() {
      return [...databases.values()].flatMap((database) => database.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'books'",
      ).get() ? database.prepare("SELECT * FROM books").all() : []);
    },
    dispose() {
      for (const database of databases.values()) database.close();
    },
  };
}