import { test, expect } from "@playwright/test";
import { installDesktopFixture, spokenStory } from "./desktop-fixture";
import { firstPage, pdfTitle } from "./pdf-fixture";

test("PDF zoom reuses selectable text, snaps across fit and restores the correct raster", async ({ page }) => {
  const desktop = await installDesktopFixture(page);
  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Import Books", exact: true }).click();
    await page.getByText(pdfTitle, { exact: true }).filter({ visible: true }).first().click();
    await expect.poll(() => page.frames().some(f => f.url().startsWith("blob:"))).toBeTruthy();
    const frame = page.frames().find(f => f.url().startsWith("blob:"))!;
    const text = frame.locator(".textLayer span").first();
    await expect(text).toBeAttached();
    const canvas = frame.locator("#canvas canvas");
    await expect(canvas).toBeVisible();
    const sizes = () => canvas.evaluate(node => {
      const host = (window.frameElement!.getRootNode() as ShadowRoot).host;
      return { page: node.getBoundingClientRect().height, width: node.getBoundingClientRect().width,
        availableHeight: host.clientHeight, availableWidth: host.clientWidth };
    });
    const fitError = async () => {
      const s = await sizes();
      return Math.min(Math.abs(s.availableHeight - s.page), Math.abs(s.availableWidth - s.width));
    };
    const wheel = (deltaY:number, ctrlKey=true) => frame.locator("#canvas").evaluate((n, options) =>
      n.dispatchEvent(new WheelEvent("wheel", { ...options, bubbles:true, cancelable:true })), {deltaY,ctrlKey});
    await page.getByRole("button", { name: "Fit whole page", exact:true }).click();
    await expect.poll(fitError).toBeLessThan(1.1);
    await text.evaluate(el => el.setAttribute("data-preserved", "yes"));
    expect(await wheel(-100, false)).toBe(true);
    expect(await wheel(120)).toBe(false);
    await expect.poll(async () => (await sizes()).page - (await sizes()).availableHeight).toBeLessThan(-8);
    await wheel(-150);
    await expect.poll(fitError).toBeLessThan(1.1);
    await wheel(-100);
    await expect.poll(async () => (await sizes()).page - (await sizes()).availableHeight).toBeGreaterThan(8);
    await wheel(150);
    await expect.poll(fitError).toBeLessThan(1.1);
    await page.getByRole("button", { name: "Fit width", exact:true }).click();
    await expect.poll(async () => Math.abs((await sizes()).availableWidth - (await sizes()).width)).toBeLessThan(1.1);
    await page.setViewportSize({width:1024,height:768});
    await expect.poll(async () => Math.abs((await sizes()).availableWidth - (await sizes()).width)).toBeLessThan(1.1);
    await canvas.evaluate(n => {
      const host = (window.frameElement!.getRootNode() as ShadowRoot).host;
      const view = n.ownerDocument;
      const holder = n.parentElement!;
      holder.dataset.swaps = "0";
      new MutationObserver(records => { holder.dataset.swaps = String(Number(holder.dataset.swaps) + records.length); }).observe(holder,{childList:true});
      for(let i=0;i<14;i++) host.setAttribute("zoom-factor", String(1.5+i*0.04));
      view.querySelector(".textLayer span")?.getBoundingClientRect();
    });
    await expect.poll(() => canvas.evaluate(n => Math.abs(n.width - n.getBoundingClientRect().width * devicePixelRatio))).toBeLessThan(2);
    await expect(frame.locator("#canvas")).toHaveAttribute("data-swaps","1");
    await expect(text).toHaveAttribute("data-preserved","yes");
  } finally { desktop.dispose(); }
});

test("keeps a double-page spread fitted after opening the outline and changing orientation", async ({page}) => {
  await page.setViewportSize({width:1440,height:900});
  const fixture = await installDesktopFixture(page,{double:true});
  try {
    await page.goto("/");
    await page.getByRole("button",{name:"Import Books",exact:true}).click();
    await page.getByText(pdfTitle,{exact:true}).filter({visible:true}).first().click();
    const input=page.getByRole("textbox",{name:"Current PDF page"});
    await input.fill("2");
    await input.press("Enter");
    const fit=page.getByRole("button",{name:"Fit whole page",exact:true});
    await fit.click();
    const measure=async () => {
      const frames=page.frames().filter(f => f.url().startsWith("blob:"));
      const visible=[];
      for (const f of frames) {
        if (f.isDetached()) continue;
        const size=await f.evaluate(() => {
          const frame = window.frameElement as HTMLElement | null;
          if (!frame || !frame.getClientRects().length || !document.querySelector("#canvas canvas")) return null;
          const host=(frame.getRootNode() as ShadowRoot).host;
          const rect=frame.getBoundingClientRect();
          return [rect.width,rect.height,host.clientWidth,host.clientHeight];
        }).catch(()=>null);
        if(size)visible.push(size);
      }
      if(!visible.length)return {count:0,error:Infinity};
      const unusedX=visible[0][2]-visible.reduce((sum,v)=>sum+v[0],0);
      const unusedY=visible[0][3]-Math.max(...visible.map(v=>v[1]));
      return {count:visible.length,error:Math.abs(Math.min(unusedX,unusedY))};
    };
    await expect.poll(async ()=>(await measure()).count).toBe(2);
    await expect.poll(async ()=>(await measure()).error).toBeLessThan(1.1);
    await page.getByTitle("Table of Contents",{exact:true}).filter({visible:true}).click();
    await expect.poll(async ()=>(await measure()).error).toBeLessThan(1.1);
    await page.setViewportSize({width:700,height:900});
    await expect.poll(async ()=>(await measure()).count).toBe(1);
    await expect.poll(async ()=>(await measure()).error).toBeLessThan(1.1);
  } finally { fixture.dispose(); }
});

test("keeps the current sentence and source page during a burst of PDF zoom input", async ({page}) => {
  const fixture=await installDesktopFixture(page,{storyteller:true});
  try {
    await page.goto("/");
    await page.getByRole("button",{name:"Import Books",exact:true}).click();
    await page.getByText(pdfTitle,{exact:true}).filter({visible:true}).first().click();
    await page.getByTitle("Storyteller Mode",{exact:true}).filter({visible:true}).click();
    const utterances=()=>page.evaluate(()=>(window as Window & {__fixtureSpeech:{utterances:string[]}}).__fixtureSpeech.utterances);
    await expect.poll(utterances).toContain(spokenStory);
    await expect.poll(()=>fixture.storyRequests.length).toBe(1);
    const frame=page.frames().find(f=>f.url().startsWith("blob:"))!;
    const audioBefore=await utterances();
    await frame.locator("#canvas").evaluate(node=>{
      for(const deltaY of [-120,-120,120,120,-120]) node.dispatchEvent(new WheelEvent("wheel",{ctrlKey:true,deltaY,bubbles:true,cancelable:true}));
    });
    await expect(frame.locator(".textLayer")).toContainText(firstPage);
    await expect(page.getByRole("textbox",{name:"Current PDF page"})).toHaveValue("1");
    await expect(frame.locator("#canvas canvas")).toBeVisible();
    expect(await utterances()).toEqual(audioBefore);
    expect(fixture.storyRequests).toHaveLength(1);
  } finally {fixture.dispose();}
});
