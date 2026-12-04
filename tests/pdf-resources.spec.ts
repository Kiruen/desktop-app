import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { installDesktopFixture } from "./desktop-fixture";

const requireApp = createRequire(resolve("packages/app/package.json"));

test("reclaims PDF resources across 24 pages of different sizes, close and reopen", async ({page}) => {
  test.setTimeout(90000);
  const { PDFDocument } = requireApp("pdf-lib") as typeof import("../packages/app/node_modules/pdf-lib");
  const pdf = await PDFDocument.create();
  pdf.setTitle("Resource lifecycle");
  for (let i=0; i<24; i++) pdf.addPage([310+i, 470+i]).drawText("Page marker "+(i+1),{x:12,y:390,size:13});
  const desktop=await installDesktopFixture(page,{imports:{
    files:{"/fixtures/lifecycle.pdf":Buffer.from(await pdf.save())},choose:()=>["/fixtures/lifecycle.pdf"],
  }});
  await page.addInitScript(()=>{
    const create=URL.createObjectURL.bind(URL), revoke=URL.revokeObjectURL.bind(URL);
    const live=new Set<string>();
    (window as any).__pdfShells=live;
    URL.createObjectURL=blob=>{
      const url=create(blob);
      if (blob instanceof Blob && blob.type==="text/html") live.add(url);
      return url;
    };
    URL.revokeObjectURL=url=>{live.delete(url);revoke(url);};
  });
  try {
    await page.goto("/");
    await page.getByRole("button",{name:"Import Books"}).click();
    const title=page.getByText("Resource lifecycle",{exact:true}).filter({visible:true});
    await title.first().click();
    const waitPage=async(i:number)=>{
      await expect.poll(async()=>{
        for (const f of page.frames()) {
          if (!f.url().startsWith("blob:")) continue;
          const correct=await f.evaluate(n=>document.querySelector("meta[name=viewport]")?.getAttribute("content")==="width="+(309+n)+", height="+(469+n) &&
            document.querySelector(".textLayer")?.textContent?.trim()==="Page marker "+n &&
            Number(document.querySelector("canvas")?.width)>0,i).catch(()=>false);
          if(correct) return true;
        }
        return false;
      }).toBe(true);
    };
    for(let i=1;i<=24;i++) {
      if(i>1) await page.getByRole("button",{name:"Next PDF page",exact:true}).click();
      await waitPage(i);
      expect(await page.evaluate(()=>(window as any).__pdfShells.size)).toBe(1);
    }
    const tab=page.locator("[data-tab-bar]").getByText("Resource lifecycle",{exact:true});

    await tab.locator("..").locator("button").dispatchEvent("click");
    await expect.poll(()=>page.evaluate(()=>(window as any).__pdfShells.size)).toBe(0);
    await title.first().click();
    await waitPage(24);
    expect(await page.evaluate(()=>(window as any).__pdfShells.size)).toBe(1);
  } finally {desktop.dispose();}
});
