import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { installDesktopFixture } from "./desktop-fixture";
import { pdfTitle } from "./pdf-fixture";

test("discovers remote voices, switches model voice and reuses previews by voice", async ({page}) => {
  const desktop = await installDesktopFixture(page, {storyteller:true});
  const calls:string[]=[];
  await page.exposeFunction("testVoiceBody",(request:{voice:string;input:string}) => {
    if (request.input.includes("星空渐渐亮起")) calls.push(request.voice);
    const length=1200;
    const wav=Buffer.alloc(44 + length*2);
    wav.write("RIFF");wav.writeUInt32LE(wav.length-8,4);wav.write("WAVEfmt ",8);
    wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
    wav.writeUInt32LE(24000,24);wav.writeUInt32LE(48000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);
    wav.write("data",36);wav.writeUInt32LE(length*2,40);
    for (let i=0;i<length;i++) wav.writeInt16LE(Math.round(2048*Math.sin(2*Math.PI*440*i/24000)),44+i*2);
    return Array.from(wav);
  });
  try {
    await page.goto("/");
    await page.evaluate(()=>{
      const api=(window as any).__TAURI_INTERNALS__;
      const original=api.invoke.bind(api);
      const rows=new Map<number,{body:number[],type:string,url:string}>();
      let serial=90000;
      api.invoke=async (command:string,args:any,...rest:any[])=>{
        if (command==="plugin:http|fetch" && args.clientConfig.url.startsWith("http://192.168.0.137:8880/v1/")) {
          const u=args.clientConfig.url;
          const speech=u.endsWith("/audio/speech");
          const body=speech ? await (window as any).testVoiceBody(JSON.parse(new TextDecoder().decode(Uint8Array.from(args.clientConfig.data))))
              : Array.from(new TextEncoder().encode(JSON.stringify(u.endsWith("/models") ? {data:[{id:"kokoro-v1.1-zh"}]} : {voices:["zf_001","zm_009","af_heart"]})));
          const id=++serial;rows.set(id,{body,type:speech?"audio/wav":"application/json",url:u});return id;
        }
        const row=rows.get(args?.rid);
        if(row && command==="plugin:http|fetch_send") return {rid:args.rid,status:200,statusText:"OK",url:row.url,headers:[["content-type",row.type]]};
        if(row && command==="plugin:http|fetch_read_body"){
          if(!row.body.length){rows.delete(args.rid);return [1];}const data=[...row.body,0];row.body=[];return data;
        }
        return original(command,args,...rest);
      };
    });
    await page.getByRole("button",{name:/^Import (Books|PDF)$/}).click();
    await page.getByText(pdfTitle,{exact:true}).filter({visible:true}).first().click();
    await page.getByTitle("Storyteller Mode",{exact:true}).filter({visible:true}).click();
    await page.getByTitle("Voice & Engine",{exact:true}).filter({visible:true}).click();
    await page.getByRole("button",{name:"Use GPU voices on 137"}).click();
    const select=page.getByRole("combobox",{name:"Narration voice"});
    await expect(select.locator("option")).toHaveCount(3);
    const preview=page.getByRole("button",{name:"Preview selected voice"});
    await select.selectOption("zm_009");await preview.click();
    await expect.poll(()=>calls.filter(v=>v==="zm_009").length).toBe(1);
    await select.selectOption("zf_001");await preview.click();
    await expect.poll(()=>calls.filter(v=>v==="zf_001").length).toBe(1);
    await select.selectOption("zm_009");await preview.click();
    await expect(preview).toBeVisible();
    expect(calls.filter(v=>v==="zm_009")).toHaveLength(1);
    await page.keyboard.press("Escape");
    await expect(page.getByTitle("Voice & Engine",{exact:true})).toContainText("zm_009");
  } finally {desktop.dispose();}
});

test("plays the ending heard in the original GPU voice preview", async ({page, playwright}) => {
  test.skip(!process.env.READER_TEST_GPU_ASR, "Requires the LAN voice and transcription services");
  test.setTimeout(90_000);
  const http=await playwright.request.newContext({ignoreHTTPSErrors:true});
  const fixture=await installDesktopFixture(page,{storyteller:true,gpuSpeech:{rate:1.3}});
  const input="星空渐渐亮起，她想起第一次走进实验室的那个清晨。";
  const transcribe=async (buffer:Buffer,name:string,type:string)=>{
    const result=await http.post("https://192.168.0.137:18443/v1/audio/transcriptions",{multipart:{
      file:{name,mimeType:type,buffer},language:"zh"
    }});
    expect(result.ok()).toBe(true);
    return String((await result.json()).text);
  };
  try {
    const original=await http.post("http://192.168.0.137:8880/v1/audio/speech",{data:{
      model:"kokoro-v1.1-zh",voice:"zf_001",input,response_format:"wav",speed:1.3
    }});
    expect(original.ok()).toBe(true);
    const source=await original.body();
    const direct=await transcribe(source,"source.wav","audio/wav");
    await page.goto("/");
    await page.getByText("Settings",{exact:true}).filter({visible:true}).first().click();
    await page.getByRole("button",{name:/Text-to-Speech|Speech|TTS/i}).filter({visible:true}).last().click();
    const chooseGpu=page.getByRole("button",{name:"Use GPU voices on 137"});
    if(await chooseGpu.isVisible()) await chooseGpu.click();
    await page.evaluate(()=>{
      const w=window as any;
      w.capture=[];
      const originalConnect=AudioNode.prototype.connect;
      AudioNode.prototype.connect=function(...args:any[]){
        const out=Reflect.apply(originalConnect,this,args);
        if(this instanceof GainNode && args[0] === this.context.destination && this.context instanceof AudioContext){
          const tap=this.context.createMediaStreamDestination();
          Reflect.apply(originalConnect,this,[tap]);
          const rec=new MediaRecorder(tap.stream,{mimeType:"audio/webm;codecs=opus"});
          w.recorder=rec;
          rec.ondataavailable=e=>w.capture.push(e.data);
          rec.start(100);
        }
        return out;
      } as typeof originalConnect;
    });
    await page.getByRole("button",{name:"Preview selected voice"}).click();
    await expect.poll(async()=>{
      const count=await page.evaluate(()=>(window as any).capture.length);
      const status=await page.getByRole("status").allTextContents();
      return count>5?"recording":status.join(" ");
    },{timeout:15000}).toBe("recording");
    await expect(page.getByRole("button",{name:"Preview selected voice"})).toBeVisible({timeout:18000});
    const bytes=await page.evaluate(async()=>{
      const w=window as any;
      if(w.recorder.state!=="inactive")await new Promise<void>(done=>{w.recorder.onstop=()=>done();w.recorder.stop();});
      return Array.from(new Uint8Array(await new Blob(w.capture).arrayBuffer()));
    });
    const recording=Buffer.from(bytes);
    const evidenceDirectory=process.env.READER_VOICE_EVIDENCE_DIR;
    if (evidenceDirectory) {
      await mkdir(evidenceDirectory,{recursive:true});
      await writeFile(join(evidenceDirectory,"synthesis.wav"),source);
      await writeFile(join(evidenceDirectory,"playback.webm"),recording);
    }
    const playback=await transcribe(recording,"playback.webm","audio/webm");
    console.log("Preview transcriptions", { direct,playback });
    for(const text of [direct,playback]){
      expect(text).toMatch(/星空/);expect(text).toMatch(/实验室|實驗室/);expect(text).toMatch(/清晨|清辰/);
    }
  } finally {fixture.dispose();await http.dispose();}
});
