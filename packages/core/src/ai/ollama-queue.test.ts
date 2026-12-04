import { expect, it, vi } from "vitest";
import { queuedInference } from "./ollama-queue";

it("serializes across response bodies and serves queued foreground work first", async () => {
  let finish!: () => void;
  const active = await queuedInference("server", "background", undefined, async () =>
    new Response(new ReadableStream({ start(controller) { finish = () => controller.close(); } })));
  const order: string[] = [];
  const run = (name: string, priority: "foreground" | "background") =>
    queuedInference("server", priority, undefined, async () => {
      order.push(name);
      return new Response(name);
    }).then(response => response.text());
  const background = run("ocr", "background");
  const foreground = run("page", "foreground");
  await Promise.resolve();
  expect(order).toEqual([]);
  finish();
  await active.text();
  await Promise.all([background, foreground]);
  expect(order).toEqual(["page", "ocr"]);
});

it("drops cancelled waiting work and releases the slot after upstream failure", async () => {
  const activeSignal = new AbortController();
  const active = await queuedInference("cancel", "foreground", activeSignal.signal, async () => new Response(new ReadableStream()));
  const queuedSignal = new AbortController();
  const request = vi.fn();
  const cancelled = queuedInference("cancel", "background", queuedSignal.signal, request);
  queuedSignal.abort();
  await expect(cancelled).rejects.toMatchObject({name: "AbortError"});
  expect(request).not.toHaveBeenCalled();
  activeSignal.abort();
  await active.text();
  await expect(queuedInference("cancel", "foreground", undefined, async () => { throw new Error("offline"); })).rejects.toThrow("offline");
  expect(await (await queuedInference("cancel", "foreground", undefined, async () => new Response("back"))).text()).toBe("back");
});

it("allows independent servers and releases a cancelled reader", async () => {
  const pending = await queuedInference("one", "background", undefined, async () => new Response(new ReadableStream()));
  const other = await queuedInference("two", "foreground", undefined, async () => new Response("independent"));
  expect(await other.text()).toBe("independent");
  await pending.body!.cancel();
  expect(await (await queuedInference("one", "foreground", undefined, async () => new Response("ready"))).text()).toBe("ready");
});
