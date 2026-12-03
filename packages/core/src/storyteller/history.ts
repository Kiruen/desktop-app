export interface ModelTurn {
  id: string;
  at: number;
  book: string;
  page: string;
  kind: string;
  model: string;
  system: string;
  input: string;
  output: string;
  ms: number;
  error?: string;
  images?: string[];
}
function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open("reading-model-turns", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("turns", { keyPath: "id" });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
export async function turns(op: "put" | "delete" | "getAll", arg?: ModelTurn | string) {
  if (typeof indexedDB === "undefined") return [];
  const db = await database();
  return new Promise<ModelTurn[]>((resolve, reject) => {
    const tx = db.transaction("turns", op === "getAll" ? "readonly" : "readwrite");
    const store = tx.objectStore("turns");
    const r =
      op === "getAll" ? store.getAll() : op === "put" ? store.put(arg) : store.delete(String(arg));
    tx.oncomplete = () => {
      db.close();
      resolve(op === "getAll" ? (r.result as ModelTurn[]) : []);
      if (op !== "getAll") globalThis.dispatchEvent(new Event("reading-turns-changed"));
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}
export function logTurn(data: Omit<ModelTurn, "id">) {
  return turns("put", { ...data, id: crypto.randomUUID() }).catch((e) =>
    console.error("Model history storage", e),
  );
}
