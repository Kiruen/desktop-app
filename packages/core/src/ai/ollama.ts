import { queuedInference, type InferencePriority } from "./ollama-queue";
import type { AIEndpoint } from "../types";
import { buildProviderModelsUrl } from "../utils/api";
import { getEndpointFetch } from "./llm-provider";

export interface RunningOllamaModel {
  name: string;
  size: number;
  size_vram: number;
  context_length?: number;
  expires_at: string;
}

export async function ollamaRequest(endpoint: AIEndpoint, route: "ps" | "chat" | "generate", body?: object, signal?: AbortSignal, priority: InferencePriority = "foreground", onDispatched?: (queuedMs: number) => void) {
  const tags = buildProviderModelsUrl("ollama", endpoint.baseUrl, endpoint.apiKey, false);
  if (!tags || endpoint.useExactRequestUrl) throw new Error("Ollama management requires a server base URL.");
  const url = tags.replace(/tags$/, route);
  const headers = new Headers();
  if (endpoint.apiKey) headers.set("authorization", "Bearer " + endpoint.apiKey);
  if (body) headers.set("content-type", "application/json");
  const queuedAt = performance.now();
  const request = () => {
    onDispatched?.(Math.round(performance.now() - queuedAt));
    return getEndpointFetch(endpoint)(url, {
    method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined, signal,
    });
  };
  const response = route === "ps" ? await request() : await queuedInference(tags, priority, signal, request);
  if (!response.ok) throw new Error("Ollama " + response.status + " " + (await response.text()).slice(0, 300));
  return response;
}

export async function* ollamaNarration(endpoint: AIEndpoint, model: string, system: string,
  prompt: string, images: string[] | undefined, temperature: number, signal: AbortSignal, outputLimit = 480, priority: InferencePriority = "foreground", onDispatched?: (queuedMs: number) => void) {
  const messages = [{ role: "system", content: system }, { role: "user", content: prompt,
    ...(images?.length ? { images: images.map(image => image.slice(image.indexOf(",") + 1)) } : {}) }];
  // Use the server context and shift settings to reuse the resident runner.
  const response = await ollamaRequest(endpoint, "chat", {
    model, stream: true, think: false, keep_alive: -1, truncate: false,
    options: { temperature, num_predict: outputLimit }, messages,
  }, signal, priority, onDispatched);
  yield* readNarration(response);
}

async function* readNarration(response: Response) {
  if (!response.body) throw new Error("Ollama returned an empty stream");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  try {
    while (true) {
      const chunk = await reader.read();
      pending += chunk.value ?? "";
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      if (chunk.done && pending.trim()) lines.push(pending);
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.error) throw new Error(String(event.error));
        if (event.message?.content) yield { content: String(event.message.content) };
        if (event.done) return;
      }
      if (chunk.done) throw new Error("Ollama closed the stream before completing the page");
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
