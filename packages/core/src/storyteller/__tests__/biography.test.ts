import {readFileSync} from "node:fs";
import {expect, it} from "vitest";
import {DEFAULT_STORYTELLER_SETTINGS} from "../types";
import {generateStorytellerNarrationStream} from "../narrator";
import type {AIConfig} from "../../types";

it.skipIf(!process.env.STORY_BIOGRAPHY_PAGES || !process.env.OLLAMA_TEST_URL)("narrates changes of subject and the calculator discovery without repeated asides",async () => {
  const pages:Record<string,{text:string;image:string}>=JSON.parse(readFileSync(process.env.STORY_BIOGRAPHY_PAGES!,"utf8"));
  const model="qwen3.5:9b";
  const aiConfig:AIConfig={endpoints:[{id:"test",name:"Ollama",provider:"ollama",apiKey:"",baseUrl:process.env.OLLAMA_TEST_URL!,models:[model],modelsFetched:true,useExactRequestUrl:false}],activeEndpointId:"test",activeModel:model,temperature:0.15,maxTokens:512,slidingWindowSize:6,thinkingEnabled:false};
  for(let round=0; round<2; round++) {
    const nearbyReferences:Array<{narratedPage:number;sourcePage:number}>=[];
    for(const page of [14,53,58,59]){
      const source=pages[page];
      const result=await generateStorytellerNarrationStream({aiConfig,bookTitle:"我看见的世界 · 李飞飞自传",snapshot:{
        pageKey:"fixed:"+(page-1),pageLabel:page+" / 367",chapterTitle:"",currentText:source.text,pageImages:[source.image],
        nearbyReferences,previousPages:[31,32,44].filter(p=>p<page).map(p=>({page:p,text:pages[p].text})),
        upcomingText:"[P.62] "+pages[62].text,isLastPage:false,sectionIndex:page-1,totalSections:367
      },settings:{...DEFAULT_STORYTELLER_SETTINGS,pageInputMode:"image",perspective:"third",persona:"mentor",condensation:"balanced",narrationLanguage:"zh",listening:{recall:7,teaser:7,experiments:[]}}});
      expect(result.script).not.toMatch(/还记得第|先记住|还会谈到它|第.{1,3}页那句话/);
      for(const reference of result.references ?? []) nearbyReferences.push({narratedPage:page,sourcePage:reference.page});
      if(page===14){expect(result.script).toContain("北京");expect(result.script).toContain("成都");expect(result.script).toMatch(/杭州|战争|抗日|战乱/);}
      if(page===53){expect(result.script).toMatch(/邮编|反向传播|辛顿/);expect(result.script).toMatch(/车库|市场/);expect(result.script).not.toContain("达特茅斯");}
      if(page===58){expect(result.script).toMatch(/正切|切线/);expect(result.script).toMatch(/车库|旧货|跳蚤市场/);expect(result.script).toMatch(/对比|对照|并排|两台|两个|两部|两边|两种|一样|相同|同样|同一|比对|与.{1,16}计算器.{0,8}不同|不同.{0,8}结果/);expect(result.script).not.toMatch(/外祖父母|第62页/);}
      if(page===59){expect(result.script).toMatch(/爱因斯坦/);expect(result.script).not.toMatch(/手抖|手在不停地颤抖/);}
      console.log("Biography",page,round,result.promptPreview?.firstSentenceMs,result.script);
    }
  }
},240000);
