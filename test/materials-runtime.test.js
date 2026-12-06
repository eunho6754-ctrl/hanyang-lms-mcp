import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';

test('Real Workers runtime extracts PDF text and scanned image with no network/font service',async()=>{
  const built=await build({stdin:{contents:`
    import {readMaterial,readMaterialImages} from './src/materials.js';
    export default {async fetch(req,env){
      const bytes=Uint8Array.from(atob(env.SAMPLE),c=>c.charCodeAt(0));
      const mock=async(url,init)=>{
        if(new URL(url).origin!=='https://learning.hanyang.ac.kr')throw Error('unexpected destination');
        if(init.headers.Authorization!=='Bearer test')throw Error('missing token');
        if(url.includes('/api/v1/'))return Response.json({id:2,filename:'sample.pdf',size:bytes.length,url:'https://learning.hanyang.ac.kr/files/2/download'});
        return new Response(bytes);
      };
      try {const args={course_id:1,file_id:2,start_unit:1,unit_count:1,page_number:3};
        return Response.json(await (new URL(req.url).pathname==='/image'?readMaterialImages:readMaterial)(args,{CANVAS_TOKEN:'test'},mock));
      }catch(e){return Response.json({error:e.message},{status:500});}
    }};`,resolveDir:process.cwd(),sourcefile:'materials-runtime-entry.js'},bundle:true,format:'esm',platform:'browser',external:['node:*','cloudflare:*'],write:false});
  const mf=new Miniflare({modules:true,script:built.outputFiles[0].text,compatibilityDate:'2026-08-04',compatibilityFlags:['nodejs_compat'],bindings:{SAMPLE:(await readFile(new URL('fixtures/material.pdf',import.meta.url))).toString('base64')}});
  try {
    for(const path of ['/text','/image']) {
      const response=await mf.dispatchFetch('https://test.example'+path);const data=await response.json();
      assert.equal(response.status,200,JSON.stringify(data));
      if(path==='/text')assert.match(JSON.parse(data.content[0].text).units[0].text,/demand and supply/);
      else assert.equal(data.content[1].mimeType,'image/png');
    }
  }finally{await mf.dispose();}
});
