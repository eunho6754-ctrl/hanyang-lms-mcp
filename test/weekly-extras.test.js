import {test} from 'node:test';
import assert from 'node:assert/strict';
import {zipSync, strToU8} from 'fflate';
import {listWeeklyItems, readWeeklyFile} from '../src/weekly.js';
import {getUpcoming, getMyGrades, readDiscussion, readConversation} from '../src/extras.js';
import {createDownloadLink, handleDownload} from '../src/actions.js';
import {withLaunch, fakeToken} from './learningx-auth-fixture.js';

const kv = () => { const m = new Map(); return {get: async k => m.get(k) ?? null, put: async (k, v) => m.set(k, v), delete: async k => m.delete(k)}; };
const env = () => ({CANVAS_TOKEN: 'CANVAS_SECRET', OAUTH_KV: kv(), PUBLIC_URL: 'https://w.example'});
const doc = zipSync({'word/document.xml': strToU8('<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>Lab14 리스트 실습</w:t></w:r></w:p></w:body></w:document>')});
const components = [
  {component_id: 1, title: 'Lecture14 영상', type: 'commons', section_title: '14주차', due_at: '2026-12-01T14:59:59Z', completed: false, attendance_status: 'none', commons_content: {content_id: 'vid01', content_type: 'movie', duration: 900}},
  {component_id: 2, title: 'Lab14', type: 'commons', section_title: '14주차', commons_content: {content_id: 'lab14x', content_type: 'file', file_name: 'Lab14.docx'}},
  {component_id: 3, title: '옛날 자료', type: 'commons', section_title: '3주차', commons_content: {content_id: 'old03', content_type: 'pdf', file_name: 'a.pdf'}},
];
function school(log) {
  const token = fakeToken();
  const inner = async (address, init) => {
    const u = new URL(address); log.push(u.pathname + u.search);
    if (u.pathname === '/api/v1/users/self') return Response.json({id: 4242, name: '홍길동', login_id: 'student01'});
    if (u.pathname.endsWith('/allcomponents_db')) { assert.equal(u.searchParams.get('user_id'), '4242'); assert.equal(u.searchParams.get('user_login'), 'student01'); return Response.json(components); }
    if (u.pathname === '/learningx/api/v1/commons/contents') return Response.json({result: {content_id: u.searchParams.get('content_id'), share_url: `https://hycms.hanyang.ac.kr/em/${u.searchParams.get('content_id')}`}});
    if (u.pathname.startsWith('/em/')) { const id = u.pathname.slice(4); return new Response(`<a href="https://hycms.hanyang.ac.kr/index.php?module=xn_media_content2013&amp;act=dispXn_media_content2013DownloadContent2&amp;content_id=${id}&amp;token=T">d</a>`); }
    if (u.hostname === 'hycms.hanyang.ac.kr') return new Response(doc, {headers: {'Content-Type': 'application/octet-stream'}});
    if (u.pathname === '/api/v1/users/self/todo') return Response.json([{type: 'submitting', course_id: 100002, context_name: '창컴', assignment: {name: 'A6', due_at: '2026-12-03T14:59:59Z'}}]);
    if (u.pathname === '/api/v1/users/self/upcoming_events') return Response.json([{title: '기말', context_code: 'course_100002', start_at: '2026-12-11T04:00:00Z'}]);
    if (u.pathname === '/api/v1/users/self/enrollments') return Response.json([{course_id: 1, enrollment_state: 'active', grades: {current_score: 91.5, current_grade: null}}]);
    if (u.pathname === '/api/v1/courses/1/discussion_topics/9') return Response.json({id: 9, title: '과학과 종교', message: '<p>의견을 쓰시오</p>', lock_at: '2026-12-11T14:59:00Z'});
    if (u.pathname === '/api/v1/courses/1/discussion_topics/9/view') return Response.json({participants: [{id: 4242, display_name: '홍길동'}, {id: 7, display_name: '친구'}], view: [{id: 1, user_id: 7, message: '친구 글', replies: [{id: 2, user_id: 4242, message: '내 답글'}]}]});
    if (u.pathname === '/api/v1/conversations/5') { assert.equal(u.searchParams.get('auto_mark_as_read'), 'false'); return Response.json({id: 5, subject: '보강', participants: [{id: 1, name: '교수'}], messages: [{author_id: 1, body: '보강합니다', created_at: '2026-11-20T01:00:00Z'}]}); }
    return new Response('nf', {status: 404});
  };
  return withLaunch(inner, {token: () => token}).fetcher;
}

test('weekly items: maps fields, filters week and upcoming, caches identity, debug lists names only', async () => {
  const e = env(), log = [];
  const r = await listWeeklyItems({course_id: 100002, week: 14, debug_fields: true}, e, school(log));
  assert.equal(r.total, 2);
  const lab = r.data.find(i => i.title === 'Lab14'); assert.equal(lab.readable, true); assert.equal(lab.content_id, 'lab14x');
  assert.equal(r.data.find(i => i.title.startsWith('Lecture')).readable, false);
  assert.ok(r.debug.component_keys.includes('commons_content') && !JSON.stringify(r.debug).includes('Lab14'));
  await listWeeklyItems({course_id: 100002, only_upcoming: true}, e, school(log));
  assert.equal(log.filter(x => x === '/api/v1/users/self').length, 1, 'identity cached');
});

test('weekly file: only course items, only files, reads text and builds download link', async () => {
  const e = env(), log = [];
  const res = await readWeeklyFile({course_id: 100002, content_id: 'lab14x', start_unit: 1, unit_count: 3, offset: 0}, e, school(log));
  assert.match(res.content[0].text, /Lab14 리스트 실습/);
  await assert.rejects(readWeeklyFile({course_id: 100002, content_id: 'vid01', start_unit: 1, unit_count: 3, offset: 0}, e, school(log)), /동영상/);
  await assert.rejects(readWeeklyFile({course_id: 100002, content_id: 'nothere', start_unit: 1, unit_count: 3, offset: 0}, e, school(log)), /찾지 못/);
  const link = await createDownloadLink({course_id: 100002, content_id: 'lab14x'}, e);
  const dl = await handleDownload(link.download_url.split('/').pop(), e, school(log));
  assert.equal(dl.status, 200); assert.match(dl.headers.get('Content-Disposition'), /Lab14\.docx/);
});

test('extras: upcoming, grades, discussion with own posts, inbox without marking read', async () => {
  const e = env(), log = [];
  const up = await getUpcoming({}, e, school(log));
  assert.equal(up.data.todo[0].title, 'A6'); assert.equal(up.data.upcoming[0].course_id, 100002);
  const g = await getMyGrades({}, e, school(log)); assert.equal(g.data[0].current_score, 91.5);
  const d = await readDiscussion({course_id: 1, topic_id: 9}, e, school(log));
  assert.equal(d.prompt, '의견을 쓰시오'); assert.equal(d.my_post_count, 1); assert.equal(d.entries[1].depth, 1);
  const c = await readConversation({conversation_id: 5}, e, school(log)); assert.equal(c.messages[0].author, '교수');
});
