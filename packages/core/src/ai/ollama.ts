import type { AIEndpoint } from "../types";
import { buildProviderModelsUrl } from "../utils/api";
import { getEndpointFetch } from "./llm-provider";

export const NARRATION_CONTEXT = 8192;

export interface RunningOllamaModel {
  name: string;
  size: number;
  size_vram: number;
  context_length?: number;
  expires_at: string;
}

export async function ollamaRequest(endpoint: AIEndpoint, route: "ps" | "chat" | "generate", body?: object, signal?: AbortSignal) {
  const tags = buildProviderModelsUrl("ollama", endpoint.baseUrl, endpoint.apiKey, false);
  if (!tags || endpoint.useExactRequestUrl) throw new Error("Ollama management requires a server base URL.");
  const url = tags.replace(/tags$/, route);
  const headers = new Headers();
  if (endpoint.apiKey) headers.set("authorization", "Bearer " + endpoint.apiKey);
  if (body) headers.set("content-type", "application/json");
  const response = await getEndpointFetch(endpoint)(url, {
    method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined, signal,
  });
  if (!response.ok) throw new Error("Ollama " + response.status + " " + (await response.text()).slice(0, 300));
  return response;
}

export async function* ollamaNarration(endpoint: AIEndpoint, model: string, system: string,
  prompt: string, images: string[] | undefined, temperature: number, signal: AbortSignal, outputLimit = 480) {
  // UTF-8 bytes bound the text token count even for code, unusual scripts and dense tables.
  const textBytes = new TextEncoder().encode(system + prompt).length;
  const required = textBytes + (images?.length ?? 0) * 3072 + outputLimit + 128;
  const context = Math.max(NARRATION_CONTEXT, 2 ** Math.ceil(Math.log2(required)));
  const response = await ollamaRequest(endpoint, "chat", {
    model, stream: true, think: false, keep_alive: -1,
    options: { temperature, num_ctx: context, num_predict: outputLimit },
    messages: [{ role: "system", content: system }, { role: "user", content: prompt,
      ...(images?.length ? { images: images.map(image => image.slice(image.indexOf(",") + 1)) } : {}) }],
  }, signal);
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
