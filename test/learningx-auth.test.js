import {test} from 'node:test';
import assert from 'node:assert/strict';
import {learningXAuth,mintLearningXToken,schoolURL,signedLaunchForm} from '../src/learningx-auth.js';
import {listLearningXResources} from '../src/learningx.js';
import {withLaunch,fakeToken,origin,form} from './learningx-auth-fixture.js';
const env={CANVAS_TOKEN:'CANVAS_SECRET',LEARNINGX_TOKEN:'IGNORED_OLD_COOKIE'};
const args={course_id:100001};

test('Canvas-only cold launch, entity preservation, cookie separation and warm reuse',async()=>{
  const token=fakeToken();let reads=0;
  const {fetcher,launches}=withLaunch(async(address,init)=>{
    reads++;assert.equal(init.headers.Authorization,'Bearer '+token);
    assert.equal(init.headers.Cookie,undefined);return Response.json([]);
  },{token:()=>token});
  for(let i=0;i<2;i++)assert.equal((await listLearningXResources(args,env,fetcher)).authentication,'canvas_sessionless');
  assert.equal(reads,2);assert.equal(launches.length,3);
  const [api,page,post]=launches;
  assert.equal(api.init.headers.Authorization,'Bearer CANVAS_SECRET');
  assert.equal(page.init.headers.Authorization,undefined);assert.equal(post.init.headers.Authorization,undefined);
  assert.equal(post.init.headers.Cookie,'launch_session=COOKIE_SECRET');
  assert.equal(new URLSearchParams(post.init.body).get('oauth_signature'),'SIGN&ATURE+=');
  for(const call of launches){assert.equal(call.init.redirect,'manual');assert.equal(call.init.credentials,'omit');}
});

test('Rejected 400/401 tokens refresh once, repeated errors remain bounded; 403 never retries',async()=>{
  for(const status of [400,401,403]) {
    let reads=0,mints=0;const seen=[];
    const {fetcher,launches}=withLaunch(async(address,init)=>{
      reads++;seen.push(init.headers.Authorization);return new Response('SECRET_BODY',{status});
    },{token:()=>fakeToken(undefined,++mints)});
    await assert.rejects(listLearningXResources(args,env,fetcher),e=>e.message.includes('HTTP '+status)&&!e.message.includes('SECRET'));
    assert.equal(reads,status===403?1:2);assert.equal(launches.length,status===403?3:6);
    if(status!==403)assert.notEqual(seen[0],seen[1]);
  }
  let reads=0;
  const {fetcher}=withLaunch(async()=>++reads===1?new Response('',{status:400}):Response.json([]));
  assert.equal((await listLearningXResources(args,env,fetcher)).total,0);assert.equal(reads,2);
});

test('Expiry and Canvas token rotation renew, with course/credential isolation',async()=>{
  let sequence=0;
  const {fetcher,launches}=withLaunch(()=>Response.json([]),{token:()=>fakeToken(sequence++===0?1:undefined,sequence)});
  await learningXAuth(1,env,fetcher);await learningXAuth(1,env,fetcher);
  assert.equal(launches.length,6);
  await learningXAuth(1,{CANVAS_TOKEN:'ROTATED'},fetcher);await learningXAuth(2,env,fetcher);
  assert.equal(launches.length,12);
  // An older in-flight failure must not evict a newer token.
  await learningXAuth(2,env,fetcher,'OLD_FAILED_TOKEN');assert.equal(launches.length,12);
});

test('Only same-school signed LTI forms accepted; scripts are never treated as forms',()=>{
  for(const value of ['https://evil.invalid/x','http://learning.hanyang.ac.kr/x','https://x@learning.hanyang.ac.kr/x','https://learning.hanyang.ac.kr/x#secret','//evil.invalid/x','/\\evil.invalid'])assert.throws(()=>schoolURL(value));
  for(const action of ['https://evil.invalid/learningx/launch','/learningx/progress','/learningx/%70rogress','/assignments/submit'])assert.throws(()=>signedLaunchForm(form(action),origin));
  assert.throws(()=>signedLaunchForm('<script>'+form()+'</script>',origin));
  assert.throws(()=>signedLaunchForm(form()+form(),origin));
  assert.throws(()=>signedLaunchForm(form().replace('oauth_signature','absent'),origin));
  assert.throws(()=>signedLaunchForm(form().replace('</form>','<input type="hidden" name="oauth_signature" value="duplicate"></form>'),origin));
});

test('Off-site redirects and preserving POST redirects never send credentials to another endpoint',async()=>{
  let calls=0;
  await assert.rejects(mintLearningXToken(1,env,async(address,init)=>{
    calls++;return Response.json({id:3,url:'https://evil.invalid/steal'});
  }),/destination/);assert.equal(calls,1);
  const fixture=withLaunch(()=>assert.fail());
  let posts=0;
  await assert.rejects(mintLearningXToken(1,env,async(address,init)=>{
    if(init.method==='POST'){posts++;return new Response(null,{status:307,headers:{Location:origin+'/learningx/other'}});}
    return fixture.fetcher(address,init);
  }),/post_redirect/);assert.equal(posts,1);
});

test('Network errors redact raw exception secrets and missing Canvas never uses old cookie',async()=>{
  await assert.rejects(mintLearningXToken(1,env,async()=>{throw Error('SECRET_TOKEN');}),e=>!e.message.includes('SECRET_TOKEN')&&e.message.includes('network'));
  await assert.rejects(listLearningXResources(args,{LEARNINGX_TOKEN:'OLD'},()=>assert.fail()),/canvas_token/);
});
