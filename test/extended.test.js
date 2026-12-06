import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runTool, canvasGet} from '../src/canvas.js';
import {checkCourseChanges} from '../src/changes.js';
const env={CANVAS_TOKEN:'fixture'};

test('Module completion stays separate from attendance; private LTI URLs are dropped',async()=>{
 const r=await runTool('list_module_items',{course_id:1,module_id:2},env,async url=>{
  const u=new URL(url);assert.equal(u.pathname,'/api/v1/courses/1/modules/2/items');
  assert.equal(u.searchParams.get('include[]'),'content_details');
  return Response.json([{id:3,title:'영상',type:'ExternalTool',external_url:'https://private.invalid?token=SECRET',completion_requirement:{type:'must_view',completed:true},content_details:{due_at:'2026-09-28T14:59:59Z'}}]);
 });
 assert.equal(r.data[0].attendance_status,'not_available');
 assert.equal(r.data[0].completion_requirement.completed,true);
 assert.equal(r.data[0].content_details.due_at_kst,'2026-09-28T23:59:59.000+09:00');
 assert.ok(!JSON.stringify(r).includes('SECRET'));
});

test('Published zero is retained; unposted grades and rubrics stay unavailable; no read-status mutation',async()=>{
 for(const posted of [true,false]) {
  const r=await runTool('get_my_feedback',{course_id:1,assignment_id:2},env,async url=>{
   const u=new URL(url);assert.equal(u.pathname,'/api/v1/courses/1/assignments/2/submissions/self');
   assert.deepEqual(u.searchParams.getAll('include[]'),['submission_comments','rubric_assessment']);
   return Response.json({assignment_id:2,score:0,grade:'0',posted_at:posted?'2026-09-20T00:00:00Z':null,
    body:'PRIVATE SUBMISSION',submission_comments:[{id:3,author_name:'교수',comment:'<p>설명을 보완하세요.</p>',author_id:999}],
    rubric_assessment:{criterion:{points:0,comments:'근거 필요'}},user_id:321});
  });
  assert.equal(r.data.score,posted?0:null);
  assert.equal(r.data.rubric===null,!posted);
  assert.equal(r.data.comments[0].comment,'설명을 보완하세요.');
  assert.ok(!JSON.stringify(r).includes('PRIVATE SUBMISSION'));
  assert.ok(!JSON.stringify(r).includes('author_id'));
 }
});

test('File metadata exposes a stable school link instead of signed download credentials',async()=>{
 const r=await runTool('list_course_files',{course_id:1},env,async()=>Response.json([{id:2,filename:'week1.pdf',size:123,url:'https://cdn.invalid/file?token=SECRET',uuid:'SECRET'}]));
 assert.equal(r.data[0].html_url,'https://learning.hanyang.ac.kr/courses/1/files/2');
 assert.ok(!JSON.stringify(r).includes('SECRET'));
});

test('Calendar course/date scoping and quiz secrets filtering',async()=>{
 await runTool('list_calendar_events',{course_id:1,start_date:'2026-09-28',end_date:'2026-10-05'},env,async url=>{
  const u=new URL(url);assert.equal(u.pathname,'/api/v1/calendar_events');
  assert.equal(u.searchParams.get('context_codes[]'),'course_1');assert.equal(u.searchParams.get('start_date'),'2026-09-28');
  return Response.json([]);
 });
 const r=await runTool('list_quizzes',{course_id:1},env,async()=>Response.json([{id:2,title:'중간',time_limit:30,access_code:'SECRET',mobile_url:'SECRET'}]));
 assert.equal(r.data[0].time_limit,30);assert.ok(!JSON.stringify(r).includes('SECRET'));
 for(const path of ['/api/v1/courses/1/assignments/2/submissions/999','/api/v1/courses/1/modules/2/items/3/done','/api/v1/users/999/files','/api/v1/courses/1/pages/../../users']) {
  await assert.rejects(canvasGet(env,path,{},async()=>{throw Error('must not fetch');}),/허용되지/);
 }
});

test('Change tracking reads all pages, separates channels, and preserves baseline on failed reads',async()=>{
 const values=new Map();let version=1,fail=false;
 const storage={...env,OAUTH_KV:{get:async key=>values.get(key)||null,put:async(key,value)=>values.set(key,value)}};
 const mock=async url=>{
  const u=new URL(url);
  if(u.pathname==='/api/v1/announcements')return fail?new Response('SECRET',{status:403}):Response.json([{id:8,title:'공지',message:'내용'}]);
  if(u.searchParams.get('page')==='2')return Response.json([{id:2,name:'과제2'}]);
  return new Response(JSON.stringify([{id:1,name:'과제1',due_at:version===1?'2026-09-28T14:59:59Z':'2026-09-29T14:59:59Z'}]),{headers:{Link:'<https://learning.hanyang.ac.kr/api/v1/courses/1/assignments?page=2>; rel="next"'}});
 };
 let r=await checkCourseChanges({course_id:1,channel:'notifications'},storage,mock);
 assert.equal(r.baseline_created,true);assert.deepEqual(r.checked_counts,{assignments:2,announcements:1});assert.equal(r.changes.length,0);
 version=2;r=await checkCourseChanges({course_id:1,channel:'notifications'},storage,mock);
 assert.equal(r.changes.length,1);assert.equal(r.changes[0].before.due_at_kst,'2026-09-28T23:59:59.000+09:00');
 assert.equal(r.changes[0].after.due_at_kst,'2026-09-29T23:59:59.000+09:00');
 r=await checkCourseChanges({course_id:1,channel:'manual'},storage,mock);assert.equal(r.baseline_created,true);
 const saved=values.get('lms-snapshot:v1:notifications:1');fail=true;
 await assert.rejects(checkCourseChanges({course_id:1,channel:'notifications'},storage,mock),/권한/);
 assert.equal(values.get('lms-snapshot:v1:notifications:1'),saved);
});
