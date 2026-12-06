import {test} from 'node:test';
import assert from 'node:assert/strict';
import {zipSync,strToU8} from 'fflate';
import {downloadLearningXMaterial,listLearningXResources,readLearningXMaterial} from '../src/learningx.js';
import {withLaunch,fakeToken} from './learningx-auth-fixture.js';

const env={LEARNINGX_TOKEN:'LEARNINGX_SECRET',CANVAS_TOKEN:'CANVAS_SECRET'};
const args={course_id:100001,resource_id:2818178};
const row={resource_id:2818178,course_id:100001,published:false,title:'계산 문제',commons_content:{content_id:'6ab49f6f697b2',content_type:'file',file_name:'문제.docx'}};
const url='https://hycms.hanyang.ac.kr/index.php?module=xn_media_content2013&act=dispXn_media_content2013DownloadContent2&content_id=6ab49f6f697b2&token=SIGNED_SECRET';
const doc=zipSync({'word/document.xml':strToU8('<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>계산 문제 다섯 개</w:t></w:r></w:p></w:body></w:document>')});
function mock({rows=[row],downloadURL=url,download,apiStatus}={}) {
  const calls=[];
  const fetcher=async (address,init)=>{
    calls.push({address,init});
    assert.equal(init.method,'GET');assert.equal(init.redirect,'manual');assert.equal(init.credentials,'omit');
    const parsed=new URL(address);
    if(parsed.origin==='https://learning.hanyang.ac.kr') {
      assert.equal(init.headers.Authorization,'Bearer '+learningToken);
      if(apiStatus)return new Response('SECRET_ERROR',{status:apiStatus});
      if(parsed.pathname.endsWith('/resources_db'))return Response.json(rows);
      assert.equal(parsed.pathname,'/learningx/api/v1/commons/contents');
      assert.equal(parsed.searchParams.get('content_id'),row.commons_content.content_id);
      return Response.json({result:{content_id:row.commons_content.content_id,share_url:'https://hycms.hanyang.ac.kr/em/6ab49f6f697b2',download_url:'https://hycms.hanyang.ac.kr/CommonsCore2/v2/services/download/unsupported'}});
    }
    assert.equal(init.headers.Authorization,undefined);assert.equal(init.headers.Cookie,undefined);
    if(parsed.pathname.startsWith('/em/')) return new Response(`<script>window.open("${downloadURL}");</script>`);
    return download?download(address,init):new Response(doc,{headers:{'Content-Type':'application/octet-stream'}});
  };
  const learningToken=fakeToken();
  return {fetcher:withLaunch(fetcher,{token:()=>learningToken}).fetcher,calls};
}

test('Lists actual resource IDs, filters inaccessible resources, searches and strips signed URLs',async()=>{
  const {fetcher}=mock({rows:[{...row,download_url:url},{...row,resource_id:2,locked_for_user:true},{...row,resource_id:3,course_id:99}]});
  const result=await listLearningXResources({course_id:100001,search_term:'문제'},env,fetcher);
  assert.equal(result.total,1);assert.equal(result.data[0].resource_id,2818178);
  assert.equal(result.data[0].downloadable,true);assert.ok(!JSON.stringify(result).includes('SIGNED_SECRET'));
});

test('Resolves the school share download each time and reuses verified document parser',async()=>{
  const {fetcher,calls}=mock();
  const result=await readLearningXMaterial(args,env,fetcher);
  assert.match(JSON.parse(result.content[0].text).units[0].text,/계산 문제 다섯 개/);
  assert.ok(!JSON.stringify(result).includes('SECRET'));
  await downloadLearningXMaterial(args,env,fetcher);
  assert.equal(calls.filter(c=>c.address.includes('/commons/contents')).length,2);
  assert.ok(calls.every(c=>!c.address.includes('/progress')));
});

test('Missing Canvas token, denied API and foreign resource fail before CMS request',async()=>{
  await assert.rejects(downloadLearningXMaterial(args,{},()=>assert.fail()),/CANVAS_TOKEN/);
  const locked=mock({rows:[]});await assert.rejects(downloadLearningXMaterial(args,env,locked.fetcher),/찾지 못/);assert.equal(locked.calls.length,1);
  await assert.rejects(downloadLearningXMaterial(args,env,mock({apiStatus:401}).fetcher),/HTTP 401/);
});

test('Rejects mismatched content, arbitrary hosts, insecure URLs, and unapproved redirects',async()=>{
  for(const unsafe of [url.replace('content_id=6ab49f6f697b2','content_id=other'),url.replace('https:','http:'),url.replace('hycms.hanyang.ac.kr','evil.invalid'),url.replace('dispXn_media_content2013DownloadContent2','delete')]) {
    const fixture=mock({downloadURL:unsafe});await assert.rejects(downloadLearningXMaterial(args,env,fixture.fetcher));assert.equal(fixture.calls.length,3);
  }
  const fixture=mock({download:()=>new Response(null,{status:302,headers:{Location:'https://127.0.0.1/secret'}})});
  await assert.rejects(downloadLearningXMaterial(args,env,fixture.fetcher),/호스트/);
  assert.equal(fixture.calls.length,4);
});

test('Rejects login HTML even when mislabeled, and oversized bodies',async()=>{
  await assert.rejects(downloadLearningXMaterial(args,env,mock({download:()=>new Response('<!doctype html><html>login</html>')}).fetcher),/HTML/);
  await assert.rejects(downloadLearningXMaterial(args,env,mock({download:()=>new Response('x',{headers:{'Content-Length':'9000000'}})}).fetcher),/8 MiB/);
});
