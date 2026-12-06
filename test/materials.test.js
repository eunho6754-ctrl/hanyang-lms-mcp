import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {zipSync,strToU8} from 'fflate';
import {downloadMaterial,readMaterial,readMaterialImages,boundedBytes,MAX_FILE_BYTES} from '../src/materials.js';
const env={CANVAS_TOKEN:'SECRET_SCHOOL_TOKEN'};
const args={course_id:1,file_id:2};
const origin='https://learning.hanyang.ac.kr';
function fixture(bytes,name='lecture.pdf',extra={}) {
  return async (url,init)=>{
    assert.equal(init.method,'GET');assert.equal(init.redirect,'manual');
    assert.equal(init.headers.Authorization,'Bearer SECRET_SCHOOL_TOKEN');
    if(new URL(url).pathname==='/api/v1/courses/1/files/2')return Response.json({id:2,filename:name,size:bytes.length,url:origin+'/files/2/download?verifier=PRIVATE',...extra});
    assert.equal(new URL(url).pathname,'/files/2/download');return new Response(bytes,{headers:{'Content-Type':'application/octet-stream'}});
  };
}
const result=r=>JSON.parse(r.content[0].text);

test('Course-scoped authorization and locked files stop before download',async()=>{
  let calls=0;
  await assert.rejects(downloadMaterial(args,env,async()=>{calls++;return Response.json({id:2,locked_for_user:true});}),/잠금/);
  assert.equal(calls,1);
  await assert.rejects(downloadMaterial(args,env,async()=>Response.json({id:3})),/ID/);
  await assert.rejects(downloadMaterial(args,env,async()=>new Response('sensitive',{status:401})),/HTTP 401/);
});

test('Redirects never leak school token; private/unapproved/arbitrary paths rejected',async()=>{
  const calls=[];
  const mock=async(url,init)=>{
    calls.push({url,init});
    if(url.includes('/api/v1/'))return Response.json({id:2,url:origin+'/files/2/download'});
    if(url.startsWith(origin))return new Response(null,{status:302,headers:{Location:'https://files.school.ac.kr/object?signature=PRIVATE'}});
    assert.equal(init.headers.Authorization,undefined);assert.equal(init.headers.Cookie,undefined);
    return new Response('text');
  };
  const r=await downloadMaterial(args,{...env,FILE_DOWNLOAD_HOSTS:'files.school.ac.kr'},mock);
  assert.equal(new TextDecoder().decode(r.bytes),'text');assert.equal(calls.length,3);
  assert.ok(!JSON.stringify(r.metadata).includes('PRIVATE'));
  for(const url of ['http://learning.hanyang.ac.kr/files/2/download','https://127.0.0.1/a','https://[::1]/a','https://169.254.169.254/a','https://foo.local/a','https://files.school.ac.kr:444/a','https://user:pass@files.school.ac.kr/a',origin+'/api/v1/users',origin+'/files/3/download']) {
    let n=0;
    await assert.rejects(downloadMaterial(args,{...env,FILE_DOWNLOAD_HOSTS:'127.0.0.1,foo.local,files.school.ac.kr'},async()=>{n++;return Response.json({id:2,url});}));
    assert.equal(n,1);
  }
  await assert.rejects(downloadMaterial(args,env,mock),/호스트: files.school.ac.kr/);
});

test('Size limits cover metadata, content-length and streamed bodies; HTML login is rejected',async()=>{
  await assert.rejects(downloadMaterial(args,env,fixture(new Uint8Array(),'x.pdf',{size:MAX_FILE_BYTES+1})),/한도/);
  await assert.rejects(boundedBytes(new Response('x',{headers:{'Content-Length':String(MAX_FILE_BYTES+1)}})),/한도/);
  await assert.rejects(boundedBytes(new Response(new Uint8Array(11)),10),/한도/);
  await assert.rejects(downloadMaterial(args,env,async url=>url.includes('/api/v1/')?Response.json({id:2,url:origin+'/files/2/download'}):new Response('<html>login</html>',{headers:{'Content-Type':'text/html'}})),/로그인/);
});

test('PDF text pagination preserves page numbers and flags scanned pages',async()=>{
  const bytes=new Uint8Array(await readFile(new URL('fixtures/material.pdf',import.meta.url)));
  let r=result(await readMaterial({...args,start_unit:1,unit_count:1},env,fixture(bytes)));
  assert.equal(r.total_units,3);assert.equal(r.unit_kind,'page');assert.match(r.units[0].text,/demand and supply/);
  assert.deepEqual(r.next,{start_unit:2,offset:0});assert.ok(!JSON.stringify(r).includes('PRIVATE'));
  r=result(await readMaterial({...args,start_unit:3},env,fixture(bytes)));
  assert.equal(r.units[0].text_available,false);assert.equal(r.next,null);
});

test('Scanned PDF images return real PNG bytes; blank image list is explicit',async()=>{
  const bytes=new Uint8Array(await readFile(new URL('fixtures/material.pdf',import.meta.url)));
  const r=await readMaterialImages({...args,page_number:3},env,fixture(bytes));
  assert.equal(r.content[1].type,'image');assert.equal(r.content[1].mimeType,'image/png');
  assert.equal(Buffer.from(r.content[1].data,'base64').subarray(1,4).toString(),'PNG');
  assert.equal(result(r).images[0].width,400);
  const no=result(await readMaterialImages({...args,page_number:1},env,fixture(bytes)));
  assert.equal(no.total_extracted_images,0);assert.equal(no.next_image_start,null);
});

function office(kind,body) {
  if(kind==='docx')return zipSync({'word/document.xml':strToU8(body)});
  return zipSync({
    'ppt/presentation.xml':strToU8('<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId r:id="r2"/><p:sldId r:id="r1"/></p:sldIdLst></p:presentation>'),
    'ppt/_rels/presentation.xml.rels':strToU8('<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/><Relationship Id="r2" Target="slides/slide2.xml"/></Relationships>'),
    'ppt/slides/slide1.xml':strToU8('<p:sld xmlns:p="p" xmlns:a="a"><a:p><a:r><a:t>Second</a:t></a:r></a:p></p:sld>'),
    'ppt/slides/slide2.xml':strToU8(body),
  });
}
test('PPTX uses presentation order, preserves Korean/entities, and DOCX uses text sections',async()=>{
  const bytes=office('pptx','<p:sld xmlns:p="p" xmlns:a="a"><a:p><a:r><a:t>수요 &amp; 공급</a:t></a:r></a:p></p:sld>');
  const r=result(await readMaterial(args,env,fixture(bytes,'경제.pptx')));
  assert.equal(r.unit_kind,'slide');assert.equal(r.units[0].text,'수요 & 공급');assert.equal(r.units[1].text,'Second');
  const doc=office('docx','<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>한계비용 25</w:t></w:r></w:p></w:body></w:document>');
  const d=result(await readMaterial(args,env,fixture(doc,'notes.docx')));assert.equal(d.unit_kind,'section');assert.equal(d.units[0].text,'한계비용 25');
});
test('Hostile XML and excessive decompression are refused',async()=>{
  for(const body of ['<!DOCTYPE x [<!ENTITY secret SYSTEM "https://evil.invalid">]><w:document>&secret;</w:document>','<w:document>'+('x'.repeat(7*1024*1024))+'</w:document>']) {
    await assert.rejects(readMaterial(args,env,fixture(office('docx',body),'test.docx')),/문서/);
  }
});
test('Long slide resumes at exact offset with no dropped text',async()=>{
  const long='가'.repeat(17000);
  const bytes=office('pptx',`<p:sld xmlns:p="p" xmlns:a="a"><a:p><a:t>${long}</a:t></a:p></p:sld>`);
  const a=result(await readMaterial(args,env,fixture(bytes,'slides.pptx')));
  assert.deepEqual(a.next,{start_unit:1,offset:16000});
  const b=result(await readMaterial({...args,...a.next},env,fixture(bytes,'slides.pptx')));
  assert.equal(a.units[0].text+b.units[0].text,long);assert.equal(b.units[1].text,'Second');
});
test('UTF-8 text and original PNG work without exposing a download URL',async()=>{
  const text=result(await readMaterial(args,env,fixture(strToU8('경제학 텍스트'),'notes.txt')));
  assert.equal(text.units[0].text,'경제학 텍스트');
  const bytes=new Uint8Array(await readFile(new URL('fixtures/sample.png',import.meta.url)));
  const img=await readMaterial(args,env,fixture(bytes,'scan.png'));
  assert.deepEqual(Buffer.from(img.content[1].data,'base64'),Buffer.from(bytes));
});
