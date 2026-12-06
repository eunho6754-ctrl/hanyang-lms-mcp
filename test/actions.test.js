import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDownloadLink, prepareSubmission, confirmSubmission, handleDownload, handleSubmitPage} from '../src/actions.js';

const ORIGIN = 'https://learning.hanyang.ac.kr';
function kv() { const m = new Map(); return {m, get: async k => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async k => { m.delete(k); }}; }
const env = () => ({OAUTH_KV: kv(), CANVAS_TOKEN: 'school-token', PUBLIC_URL: 'https://w.example'});
const json = (v, status = 200, headers = {}) => new Response(JSON.stringify(v), {status, headers: {'Content-Type': 'application/json', ...headers}});
const future = new Date(Date.now() + 86400000).toISOString();
const past = new Date(Date.now() - 86400000).toISOString();

function school(assignment, log) {
  return async (url, init = {}) => {
    const u = new URL(url); log.push({method: init.method || 'GET', url: u.href, auth: init.headers?.Authorization, body: init.body});
    if (u.pathname === '/api/v1/courses/1/assignments/2') return json(assignment);
    if (u.pathname === '/api/v1/courses/1/assignments/2/submissions/self/files') return json({upload_url: 'https://upload.example/files?sig=1', upload_params: {key: 'k'}, file_param: 'file'});
    if (u.href.startsWith('https://upload.example/')) return new Response(null, {status: 302, headers: {Location: `${ORIGIN}/api/v1/files/77/create_success?uuid=x`}});
    if (u.pathname === '/api/v1/files/77/create_success') return json({id: 77});
    if (u.pathname === '/api/v1/courses/1/assignments/2/submissions') return json({workflow_state: 'submitted', submitted_at: new Date().toISOString(), attempt: 1});
    if (u.pathname === '/api/v1/courses/1/discussion_topics/9/entries') return json({id: 5, created_at: new Date().toISOString()});
    if (u.pathname === '/api/v1/courses/1/files/3') return json({id: 3, filename: '강의자료.pdf', size: 5, 'content-type': 'application/pdf', url: `${ORIGIN}/files/3/download?verifier=v`});
    if (u.pathname === '/files/3/download') return new Response(new Uint8Array([37, 80, 68, 70, 45]), {headers: {'Content-Type': 'application/pdf'}});
    return new Response('not found', {status: 404});
  };
}

test('download link: one of file_id/resource_id, 10-minute token, serves the original file', async () => {
  const e = env();
  await assert.rejects(createDownloadLink({course_id: 1, file_id: 3, resource_id: 4}, e));
  const r = await createDownloadLink({course_id: 1, file_id: 3}, e);
  assert.match(r.download_url, /^https:\/\/w\.example\/dl\/[A-Za-z0-9_-]{32}$/);
  const res = await handleDownload(r.download_url.split('/').pop(), e, school({}, []));
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Content-Disposition'), /filename\*=UTF-8''%EA%B0%95/);
  assert.equal((await res.arrayBuffer()).byteLength, 5);
  assert.equal((await handleDownload('A'.repeat(32), e, school({}, []))).status, 410);
});

test('text submission requires prepare then confirm; token is single use; nothing written on prepare', async () => {
  const e = env(), log = [];
  const a = {id: 2, name: '에세이', submission_types: ['online_text_entry'], due_at: future, lock_at: future};
  const p = await prepareSubmission({course_id: 1, assignment_id: 2, kind: 'text', text: '첫 줄\n\n둘째 <b>문단</b>'}, e, school(a, log));
  assert.equal(p.status, 'awaiting_owner_confirmation');
  assert.ok(log.every(x => x.method === 'GET'), 'prepare must not write');
  const c = await confirmSubmission({confirm_token: p.confirm_token}, e, school(a, log));
  assert.equal(c.status, 'submitted');
  const post = log.find(x => x.method === 'POST');
  assert.match(post.body.toString(), /online_text_entry/);
  const sent = new URLSearchParams(post.body.toString()).get('submission[body]');
  assert.ok(sent.includes('&#60;b&#62;') && !sent.includes('<b>'), 'html is escaped: ' + sent);
  assert.ok(sent.includes('</p><p>'), 'paragraphs kept');
  await assert.rejects(confirmSubmission({confirm_token: p.confirm_token}, e, school(a, log)), /만료|이미/);
});

test('discussion posts to the topic; quizzes, locked and wrong types are refused', async () => {
  const e = env(), log = [];
  const d = {id: 2, name: '토론', submission_types: ['discussion_topic'], discussion_topic: {id: 9}, lock_at: future};
  const p = await prepareSubmission({course_id: 1, assignment_id: 2, kind: 'discussion', text: '의견'}, e, school(d, log));
  const c = await confirmSubmission({confirm_token: p.confirm_token}, e, school(d, log));
  assert.equal(c.status, 'posted');
  await assert.rejects(prepareSubmission({course_id: 1, assignment_id: 2, kind: 'text', text: 'x'}, e, school({id: 2, submission_types: ['online_quiz'], is_quiz_assignment: true}, [])), /퀴즈/);
  await assert.rejects(prepareSubmission({course_id: 1, assignment_id: 2, kind: 'text', text: 'x'}, e, school({id: 2, submission_types: ['online_text_entry'], lock_at: past}, [])), /마감/);
  await assert.rejects(prepareSubmission({course_id: 1, assignment_id: 2, kind: 'file'}, e, school({id: 2, submission_types: ['online_text_entry']}, [])), /파일 업로드/);
});

test('file submission: owner page, origin check, extension check, upload without school token, single use', async () => {
  const e = env(), log = [];
  const a = {id: 2, name: '과제11', submission_types: ['online_upload'], allowed_extensions: ['pdf'], due_at: future, lock_at: future};
  const p = await prepareSubmission({course_id: 1, assignment_id: 2, kind: 'file'}, e, school(a, log));
  const token = p.upload_page_url.split('/').pop();
  const get = await handleSubmitPage(token, new Request(p.upload_page_url), e, school(a, log));
  assert.match(await get.text(), /과제11/);
  const make = (name, origin = 'https://w.example', confirm = 'yes') => {
    const f = new FormData(); f.append('files', new File([new Uint8Array([1, 2, 3])], name, {type: 'application/pdf'})); f.append('confirm', confirm);
    return new Request(p.upload_page_url, {method: 'POST', body: f, headers: {Origin: origin}});
  };
  assert.equal((await handleSubmitPage(token, make('a.pdf', 'https://evil.example'), e, school(a, log))).status, 403);
  assert.equal((await handleSubmitPage(token, make('a.pdf', undefined, 'no'), e, school(a, log))).status, 400);
  assert.ok(e.OAUTH_KV.m.has(`act:up:${token}`), 'rejected attempts keep the link');
  const ok = await handleSubmitPage(token, make('풀이.pdf'), e, school(a, log));
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.match(await ok.text(), /제출 완료/);
  const up = log.find(x => x.url.startsWith('https://upload.example/'));
  assert.equal(up.auth, undefined, 'school token never sent to upload host');
  assert.match(log.findLast(x => x.method === 'POST').body.toString(), /file_ids%5D%5B%5D=77/);
  assert.equal((await handleSubmitPage(token, make('풀이.pdf'), e, school(a, log))).status, 410);
});

test('wrong extension is refused before upload', async () => {
  const e = env(), log = [];
  const a = {id: 2, name: '과제', submission_types: ['online_upload'], allowed_extensions: ['pdf'], lock_at: future};
  const p = await prepareSubmission({course_id: 1, assignment_id: 2, kind: 'file'}, e, school(a, log));
  const token = p.upload_page_url.split('/').pop();
  const f = new FormData(); f.append('files', new File(['x'], 'hack.exe')); f.append('confirm', 'yes');
  const r = await handleSubmitPage(token, new Request(p.upload_page_url, {method: 'POST', body: f, headers: {Origin: 'https://w.example'}}), e, school(a, log));
  assert.equal(r.status, 400);
  assert.ok(!log.some(x => x.method === 'POST'));
});
