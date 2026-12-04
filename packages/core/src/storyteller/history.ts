import type { StorytellerCachedPage } from "./types";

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
  imageGroup?: string;
  imageCount?: number;
}

type StoredPage = { scope: string; page: StorytellerCachedPage };

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("reading-model-turns", 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      const tx = request.transaction!;
      if (!db.objectStoreNames.contains("turns")) db.createObjectStore("turns", {keyPath:"id"});
      db.createObjectStore("pages", {keyPath:["scope","page.pageKey"]});
      db.createObjectStore("images");
      db.createObjectStore("owners", {keyPath:"owner"}).createIndex("group","group");
      // Move one old record at a time. Metadata and the image move commit together.
      const cursor = tx.objectStore("turns").openCursor();
      cursor.onsuccess = () => {
        const item = cursor.result;
        if (!item) return;
        const row = item.value as ModelTurn;
        if (row.images?.length) {
          const group = "legacy-turn/" + row.id;
          tx.objectStore("images").put(row.images, group);
          tx.objectStore("owners").put({owner:"turn/"+row.id,group});
          item.update({...row, images:undefined, imageGroup:group, imageCount:row.images.length});
        }
        item.continue();
      };
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
  });
}

async function transaction<T>(stores: string[], mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => IDBRequest<T> | undefined): Promise<T | undefined> {
  const db = await database();
  return new Promise((resolve,reject) => {
    try {
      const tx = db.transaction(stores,mode);
      let result: IDBRequest<T> | undefined;
      tx.oncomplete = () => {db.close(); resolve(result?.result);};
      tx.onabort = () => {db.close(); reject(tx.error ?? new Error("Storage transaction aborted"));};
      try { result = work(tx); } catch (error) {tx.abort(); reject(error);}
    } catch (error) {db.close(); reject(error);}
  });
}

/** An inference and its cached narration share one attachment group. */
function setImages(tx: IDBTransaction, owner: string, group?: string, images?: string[]) {
  const owners = tx.objectStore("owners");
  const blobs = tx.objectStore("images");
  const previous = owners.get(owner);
  previous.onsuccess = () => {
    const old = previous.result?.group as string | undefined;
    if (group) {
      owners.put({owner,group});
      if (images?.length) {
        const exists = blobs.getKey(group);
        exists.onsuccess = () => { if (!exists.result) blobs.put(images,group); };
      }
    } else owners.delete(owner);
    if (old && old !== group) {
      const refs = owners.index("group").count(old);
      refs.onsuccess = () => {if (!refs.result) blobs.delete(old);};
    }
  };
}

export async function readStoryImages(group: string): Promise<string[]> {
  return (await transaction(["images"],"readonly", tx => tx.objectStore("images").get(group))) ?? [];
}

export async function loadArchivedPages(): Promise<StoredPage[]> {
  return (await transaction(["pages"],"readonly",tx=>tx.objectStore("pages").getAll())) ?? [];
}

export async function storeArchivedPage(scope: string, page: StorytellerCachedPage): Promise<StorytellerCachedPage> {
  const preview = page.promptPreview;
  const images = preview?.pageImages;
  const group = preview?.imageGroup ?? (images?.length ? crypto.randomUUID() : undefined);
  const compact = preview ? {...page,promptPreview:{...preview,pageImages:undefined,imageGroup:group}} : page;
  await transaction(["pages","images","owners"],"readwrite",tx=>{
    setImages(tx,"page/"+JSON.stringify([scope,page.pageKey]),group,images);
    return tx.objectStore("pages").put({scope,page:compact});
  });
  return compact;
}

export async function deleteArchivedPage(scope: string, pageKey: string) {
  await transaction(["pages","images","owners"],"readwrite",tx=>{
    setImages(tx,"page/"+JSON.stringify([scope,pageKey]));
    return tx.objectStore("pages").delete([scope,pageKey]);
  });
}

export async function turns(op: "put" | "delete" | "getAll", arg?: ModelTurn | string): Promise<ModelTurn[]> {
  if (typeof indexedDB === "undefined") return [];
  if (op === "getAll") return (await transaction(["turns"],"readonly",tx=>tx.objectStore("turns").getAll())) ?? [];
  await transaction(["turns","images","owners"],"readwrite",tx=>{
    const store = tx.objectStore("turns");
    if (op === "delete") {
      setImages(tx,"turn/"+String(arg));
      return store.delete(String(arg));
    }
    const row = arg as ModelTurn;
    const group = row.imageGroup ?? (row.images?.length ? crypto.randomUUID() : undefined);
    setImages(tx,"turn/"+row.id,group,row.images);
    store.put({...row,images:undefined,imageGroup:group,imageCount:row.images?.length ?? row.imageCount});
    return undefined;
  });
  globalThis.dispatchEvent(new Event("reading-turns-changed"));
  return [];
}

export function logTurn(data: Omit<ModelTurn, "id">) {
  return turns("put", { ...data, id: crypto.randomUUID() }).catch(e => console.error("Model history storage", e));
}
