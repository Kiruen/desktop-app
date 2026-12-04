import { resolve } from "node:path";
import { test, expect } from "@playwright/test";
import { installDesktopFixture } from "./desktop-fixture";

const coreModule = (file: string) => "/@fs/" + resolve("packages/core/src", file).replaceAll("\\", "/");

const screenshot = "data:image/png;base64," + "QUJD".repeat(8192);
const pageRecord = {
  pageKey:"fixed:28", pageLabel:"29 / 297", script:"本页讲稿。",speechSegments:["本页讲稿。"],
  sourceExcerpt:"本页原文",updatedSummary:"摘要",cachedAt:100,
  promptPreview:{systemPrompt:"system",userPrompt:"user",pageImages:[screenshot],imageCount:1,
    imageBytesApprox:24576,estimatedInputChars:10,durationMs:500},
};
const fixtureData = {cacheVersion:1,settings:{},cachedPagesByBook:{book:{"fixed:28":pageRecord}}};

test("moves inline screenshots out of settings and retains the original input on reopen",async({page})=>{
  const app = await installDesktopFixture(page,{storyArchiveFixture:fixtureData});
  try {
    await page.goto("/");
    await expect.poll(()=>app.savedNarrations()).toBe(1);
    await expect.poll(()=>app.narrationSettingsFile().includes("data:image")).toBe(false);
    const [record] = await app.cachedNarrations() as typeof pageRecord[];
    expect(record.script).toEqual(pageRecord.script);
    expect(record.promptPreview.pageImages).toBeUndefined();
    const stored = await page.evaluate(async(spec) => {
      const db = await new Promise<IDBDatabase>((resolve,reject)=>{
        const request=indexedDB.open("reading-model-turns");
        request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
      });
      const result=await new Promise((resolve,reject)=>{
        const req=db.transaction("images").objectStore("images").get(spec);
        req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
      });
      db.close();return result;
    },(record.promptPreview as {imageGroup?:string}).imageGroup!);
    expect(stored).toEqual([screenshot]);
    await page.reload();
    await expect.poll(()=>app.savedNarrations()).toBe(1);
    expect(app.narrationSettingsFile().length).toBeLessThan(12_000);
  } finally {app.dispose();}
});

test("retains the exact legacy entry when page storage fails and retries migration on restart",async({page})=>{
  const app=await installDesktopFixture(page,{storyArchiveFixture:fixtureData});
  await page.addInitScript(()=>{
    if(sessionStorage.getItem("fail-archive")==="done") return;
    sessionStorage.setItem("fail-archive","done");
    const original=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){
      if(this.name==="pages") throw new DOMException("Test quota","QuotaExceededError");
      return original.apply(this,args);
    };
  });
  try {
    await page.goto("/");
    await expect.poll(()=>app.narrationSettingsFile().includes("archiveRecovery")).toBe(true);
    expect(Object.values(JSON.parse(app.narrationSettingsFile()).archiveRecovery)).toContainEqual(pageRecord);
    await page.reload();
    await expect.poll(()=>app.savedNarrations()).toBe(1);
    await expect.poll(()=>app.narrationSettingsFile().includes("data:image")).toBe(false);
  } finally {app.dispose();}
});


test("shared evidence survives one owner's deletion and releases after the last owner", { tag: "@archive-storage" }, async({page})=>{
  const app=await installDesktopFixture(page);
  try {
    await page.goto("/");
    const result = await page.evaluate(async ({fixture,image,historyModule}) => {
      const api = await import(historyModule);
      const group=crypto.randomUUID(),scope="test-shared";
      const input = {...fixture,promptPreview:{...fixture.promptPreview,imageGroup:group}};
      await api.storeArchivedPage(scope,input);
      await api.turns("put",{id:"turn1",book:"Book",page:"29",imageGroup:group,images:[image]});
      const meta = (await api.turns("getAll")).find((r:{id:string})=>r.id==="turn1");
      await api.deleteArchivedPage(scope,fixture.pageKey);
      const images=await api.readStoryImages(group);
      await api.turns("delete","turn1");
      return [meta.images===undefined,meta.imageCount,images[0]===image,(await api.readStoryImages(group)).length];
    },{fixture:pageRecord,image:screenshot,historyModule:coreModule("storyteller/history.ts")});
    expect(result).toEqual([true,1,true,0]);
  } finally {app.dispose();}
});

test("multiple scanned pages keep only metadata in state and never rewrite settings on page saves", { tag: "@archive-storage" }, async({page})=>{
  const app=await installDesktopFixture(page,{storyArchiveFixture:{cacheVersion:1,settings:{}}});
  try {
    await page.goto("/");
    await expect.poll(()=>app.narrationSettingsFile().includes("archiveRecovery")).toBe(true);
    const original=app.narrationSettingsFile();
    const result=await page.evaluate(async ({ record, storeModule, persistModule })=>{
      const {useStorytellerStore:store}=await import(storeModule);
      const {flushAllWrites}=await import(persistModule);
      const pages=48,scope="scan-test",image="data:image/jpeg;base64,"+"QUJD".repeat(65536);
      for(let i=0;i<pages;i++){
        store.getState().saveCachedPage(scope,{...record,pageKey:"page-"+i,promptPreview:{...record.promptPreview,pageImages:[image+i]}});
        if(i%5===4) await flushAllWrites();
      }
      await flushAllWrites();
      const cached=Object.values(store.getState().cachedPagesByBook[scope]) as typeof record[];
      return {count:cached.length,inputChars:pages*image.length,residentChars:JSON.stringify(cached).length,inline:cached.filter(row=>row.promptPreview.pageImages?.length).length};
    },{record:pageRecord,storeModule:coreModule("stores/storyteller-store.ts"),persistModule:coreModule("stores/persist.ts")});
    console.log("Scanned page archive measurement",result);
    expect(result.count).toBe(48);
    expect(result.inline).toBe(0);
    expect(result.residentChars).toBeLessThan(result.inputChars/100);
    expect(app.narrationSettingsFile()).toBe(original);
    await page.reload();
    await expect.poll(() => app.savedNarrations()).toBe(48);
  } finally {app.dispose();}
});
