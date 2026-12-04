import { Channel, invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

type LocalHttpStreamEvent =
  | {
      event: "start";
      data: {
        status: number;
        statusText: string;
        headers: Array<[string, string]>;
      };
    }
  | { event: "chunk"; data: number[] }
  | { event: "end" }
  | { event: "error"; data: string };

function isLocalHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "[::1]") return true;
    if (/^\[f[cd][\da-f]{2}:/.test(host)) return true;
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
    const [first, second] = host.split(".").map(Number);
    return first === 127 || first === 10 || (first === 192 && second === 168)
      || (first === 172 && second >= 16 && second <= 31);
  } catch {
    return false;
  }
}

async function fetchViaLocalRustProxy(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const req = new Request(input, init);
  if (req.signal?.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }

  const headers = Array.from(req.headers.entries());
  // The base64 images already form part of the JSON text. Expanding UTF-8 into
  // a JS number array made a second, much larger JSON message for Tauri.
  const bodyText = typeof init?.body === "string" ? init.body : null;
  const buffer = req.body && bodyText === null ? await req.arrayBuffer() : null;
  const body = buffer?.byteLength ? Array.from(new Uint8Array(buffer)) : null;

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const pendingChunks: Uint8Array[] = [];
    let ended = false;
    let streamError: string | null = null;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
        for (const chunk of pendingChunks) {
          controller.enqueue(chunk);
        }
        pendingChunks.length = 0;
        if (streamError) {
          controller.error(new Error(streamError));
        } else if (ended) {
          controller.close();
        }
      },
    });

    const onEvent = new Channel<LocalHttpStreamEvent>((message) => {
      if (ended || req.signal.aborted) return;
      if (message.event === "start") {
        if (settled) return;
        settled = true;
        const responseHeaders = new Headers();
        for (const [k, v] of message.data.headers) {
          try {
            responseHeaders.append(k, v);
          } catch {
            // ignore invalid header names/values
          }
        }
        resolve(
          new Response(message.data.status === 204 ? null : stream, {
            status: message.data.status,
            statusText: message.data.statusText,
            headers: responseHeaders,
          }),
        );
      } else if (message.event === "chunk") {
        const bytes = new Uint8Array(message.data);
        if (streamController) {
          streamController.enqueue(bytes);
        } else {
          pendingChunks.push(bytes);
        }
      } else if (message.event === "end") {
        ended = true;
        if (streamController) {
          streamController.close();
        }
      } else if (message.event === "error") {
        streamError = message.data;
        if (!settled) {
          settled = true;
          reject(new Error(message.data));
        } else if (streamController) {
          streamController.error(new Error(message.data));
        }
      }
    });

    const requestId = crypto.randomUUID();
    const onAbort = () => {
      void invoke("cancel_local_http", { requestId }).catch(() => {});
      if (!settled) {
        settled = true;
        reject(new DOMException("The operation was aborted.", "AbortError"));
      }
      if (streamController) {
        try {
          streamController.error(new DOMException("The operation was aborted.", "AbortError"));
        } catch {
          // already closed
        }
      }
    };
    req.signal?.addEventListener("abort", onAbort, { once: true });

    if (req.signal.aborted) { onAbort(); return; }
    void invoke("local_http_fetch", {
      requestId,
      url: req.url,
      method: req.method,
      headers,
      body,
      bodyText,
      onEvent,
    }).catch((err) => {
      if (!settled) {
        settled = true;
        reject(err instanceof Error ? err : new Error(String(err)));
      } else if (streamController && !ended) {
        streamController.error(err instanceof Error ? err : new Error(String(err)));
      }
    }).finally(() => req.signal.removeEventListener("abort", onAbort));
  });
}

/**
 * Desktop fetch adapter for AI requests:
 * - Loopback and private LAN URLs (Ollama / LM Studio / local servers) go through Rust reqwest with
 *   `no_proxy()` and stripped `Origin` headers so Ollama never returns 403 Forbidden.
 * - Remote URLs use `@tauri-apps/plugin-http` to bypass CORS.
 */
export const desktopAIFetch: typeof globalThis.fetch = async (
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> => {
  const url =
    typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

  if (isLocalHttpUrl(url)) {
    return fetchViaLocalRustProxy(input, init);
  }
  return (tauriFetch as typeof globalThis.fetch)(input, init);
};
