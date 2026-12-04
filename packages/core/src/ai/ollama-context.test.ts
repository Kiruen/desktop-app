import { beforeEach, expect, it, vi } from "vitest";
import type { AIEndpoint } from "../types";
import { ollamaNarration } from "./ollama";

const fetcher = vi.hoisted(() => vi.fn());
vi.mock("./llm-provider", () => ({ getEndpointFetch: () => fetcher }));
const endpoint = { provider: "ollama", baseUrl: "http://localhost:11434" } as AIEndpoint;
const prompt = "首段：书中开头。"+"读者跟着讲解理解本页内容。".repeat(360)+"末段：唯一编号 7829。";
const picture = ["data:image/jpeg;base64,AA=="];
const body = (i: number) => JSON.parse(fetcher.mock.calls[i][1].body);
const done = () => new Response(JSON.stringify({ message: { content: "OK" }, done: true }) + "\n");
async function read(images: string[] = picture) {
  let text = "";
  for await (const part of ollamaNarration(endpoint, "qwen3.5:9b", "系统说明", prompt, images, 0, new AbortController().signal)) text += part.content;
  return text;
}
beforeEach(() => fetcher.mockReset());

it("uses the server context for text and illustrated pages and sends their complete sources", async () => {
  fetcher.mockResolvedValueOnce(done()).mockResolvedValueOnce(done());
  expect(await read()).toBe("OK");
  expect(await read([])).toBe("OK");
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(body(0)).toMatchObject({ truncate: false,
    messages: [{ content: "系统说明" }, { content: prompt, images: ["AA=="] }] });
  expect(body(0)).not.toHaveProperty("shift");
  expect(body(1)).not.toHaveProperty("shift");
  expect(body(1).messages).toEqual([
    { role: "system", content: "系统说明" },
    { role: "user", content: prompt },
  ]);
  expect(body(0).options).toEqual({ temperature: 0, num_predict: 480 });
  expect(body(1).options).toEqual(body(0).options);
});

it("surfaces a context overflow without loading another context", async () => {
  fetcher.mockResolvedValueOnce(new Response('{"error":"input length exceeds the context length"}', {status: 400}));
  await expect(read()).rejects.toThrow(/context length/);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("never allocates a larger runner after a memory error or partially spoken reply", async () => {
  fetcher.mockResolvedValueOnce(new Response('{"error":"std::bad_alloc"}', {status: 500}));
  await expect(read()).rejects.toThrow(/bad_alloc/);
  expect(fetcher).toHaveBeenCalledTimes(1);
  fetcher.mockReset();
  fetcher.mockResolvedValueOnce(new Response('{"message":{"content":"开头"}}\n{"error":"input length exceeds the context length"}\n'));
  await expect(read()).rejects.toThrow(/context length/);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
