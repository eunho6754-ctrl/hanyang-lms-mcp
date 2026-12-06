import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';

test('Workers runtime: cookie headers, auto re-authentication and warm cache across requests',async()=>{
  const built=await build({stdin:{contents:`
    import {listLearningXResources} from './src/learningx.js';
    import {withLaunch,fakeToken} from './test/learningx-auth-fixture.js';
    let reads=0,mints=0;
    const fixture=withLaunch(async()=>++reads===1?new Response('',{status:400}):Response.json([]),{token:()=>fakeToken(undefined,++mints)});
    export default {async fetch(){
      try {const data=await listLearningXResources({course_id:100001},{CANVAS_TOKEN:'CANVAS_SECRET',LEARNINGX_TOKEN:'OLD'},fixture.fetcher);
        return Response.json({data,reads,mints,launches:fixture.launches.length});
      } catch(e){return Response.json({error:e.message},{status:500});}
    }};`,resolveDir:process.cwd(),sourcefile:'learningx-auth-runtime-entry.js'},bundle:true,format:'esm',platform:'browser',external:['node:*','cloudflare:*'],write:false});
  const mf=new Miniflare({modules:true,script:built.outputFiles[0].text,compatibilityDate:'2026-08-04',compatibilityFlags:['nodejs_compat']});
  try {
    for(let i=0;i<2;i++) {
      const response=await mf.dispatchFetch('https://test.example/');const data=await response.json();
      assert.equal(response.status,200,JSON.stringify(data));
      assert.equal(data.data.authentication,'canvas_sessionless');
      assert.equal(data.mints,2);assert.equal(data.launches,6);assert.equal(data.reads,i+2);
      assert.ok(!JSON.stringify(data).includes('SECRET'));
    }
  }finally{await mf.dispose();}
});
