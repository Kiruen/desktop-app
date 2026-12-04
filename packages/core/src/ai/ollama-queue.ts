export type InferencePriority = "foreground" | "background";

type Waiter = {
  priority: InferencePriority;
  grant: () => void;
};

const queues = new Map<string, Waiter[]>();

async function acquire(key: string, priority: InferencePriority, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const queue = queues.get(key);
  if (!queue) queues.set(key, []);
  else await new Promise<void>((resolve, reject) => {
    const abort = () => {
      const index = queue.indexOf(waiter);
      if (index !== -1) queue.splice(index, 1);
      reject(signal?.reason);
    };
    const waiter = { priority, grant() {
      signal?.removeEventListener("abort", abort);
      resolve();
    } };
    const firstBackground = queue.findIndex(item => item.priority === "background");
    if (priority === "foreground" && firstBackground !== -1) queue.splice(firstBackground, 0, waiter);
    else queue.push(waiter);
    signal?.addEventListener("abort", abort, { once: true });
  });

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = queues.get(key)?.shift();
    if (next) next.grant();
    else queues.delete(key);
  };
}

// Ollama returns the HTTP headers before inference finishes. Keep the slot
// through the response body so a background reader cannot overlap the next page.
export async function queuedInference(
  key: string, priority: InferencePriority, signal: AbortSignal | undefined, request: () => Promise<Response>,
) {
  const release = await acquire(key, priority, signal);
  try {
    signal?.throwIfAborted();
    const res = await request();
    if (!res.body) { release(); return res; }
    const reader = res.body.getReader();
    function close() {
      signal?.removeEventListener("abort", abort);
      release();
    }
    function abort() {
      void reader.cancel(signal?.reason).catch(() => {}).finally(close);
    }
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const chunk = await reader.read();
          if (chunk.done) { close(); controller.close(); }
          else controller.enqueue(chunk.value);
        } catch (error) { close(); controller.error(error); }
      },
      async cancel(reason) { try { await reader.cancel(reason); } finally { close(); } },
    });
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  } catch (error) { release(); throw error; }
}
