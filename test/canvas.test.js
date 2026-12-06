import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseCanvasJSON, assignment, koreanTime, canvasGet, runTool} from '../src/canvas.js';

test('Canvas prefix, Korea deadline and unknown personal submission', () => {
  const raw = parseCanvasJSON('while(1);[{"id":1,"due_at":"2026-09-21T14:59:59Z","has_submitted_submissions":true,"secure_params":"SECRET"}]')[0];
  const item = assignment(raw);
  assert.equal(item.due_at_kst, '2026-09-21T23:59:59.000+09:00');
  assert.equal(item.my_submission, null);
  assert.ok(!JSON.stringify(item).includes('SECRET'));
  assert.equal(koreanTime(null), null);
});
test('Only fixed GET destination receives token, follows no redirects', async () => {
  let calls = 0;
  const mock = async (url, options) => {
    calls++;
    assert.equal(new URL(url).origin, 'https://learning.hanyang.ac.kr');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.Authorization, 'Bearer fixture-token');
    return new Response('', {status: 302, headers: {Location: 'https://evil.invalid'}});
  };
  await assert.rejects(canvasGet({CANVAS_TOKEN: 'fixture-token'}, '/api/v1/courses', {}, mock), /전달하지/);
  assert.equal(calls, 1);
  await assert.rejects(canvasGet({CANVAS_TOKEN: 'fixture-token'}, '//evil.invalid', {}, mock), /허용되지/);
  assert.equal(calls, 1);
});
test('Pagination is explicit and rejects cross-origin links', async () => {
  const mock = async () => new Response('[]', {headers: {Link: '<https://learning.hanyang.ac.kr/api/v1/courses?page=2>; rel="next"'}});
  const r = await runTool('list_courses', {page: 1}, {CANVAS_TOKEN: 'fixture-token'}, mock);
  assert.equal(r.has_more, true); assert.equal(r.next_page, 2);
  await assert.rejects(canvasGet({CANVAS_TOKEN: 'fixture-token'}, '/api/v1/courses', {}, async () =>
    new Response('[]', {headers: {Link: '<https://evil.invalid/?page=2>; rel="next"'}})), /予|예상/);
});
test('Submission uses self endpoint; sensitive unrelated fields are dropped', async () => {
  const r = await runTool('get_my_submission', {course_id: 100001, assignment_id: 1}, {CANVAS_TOKEN: 'fixture-token'}, async url => {
    assert.ok(url.endsWith('/assignments/1/submissions/self'));
    return Response.json({assignment_id: 1, workflow_state: 'submitted', submitted_at: '2026-09-20T15:00:00Z', body: 'PRIVATE', user_id: 999});
  });
  assert.equal(r.data.workflow_state, 'submitted');
  assert.equal(r.data.submitted_at_kst, '2026-09-21T00:00:00.000+09:00');
  assert.ok(!JSON.stringify(r).includes('PRIVATE'));
});
test('Auth and rate limit errors stay distinguishable without echoing upstream', async () => {
  for (const [status, pattern] of [[401, /HTTP 401/], [403, /권한/], [429, /한도/]]) {
    await assert.rejects(canvasGet({CANVAS_TOKEN: 'fixture'}, '/api/v1/courses', {}, async () => new Response('SECRET', {status})), pattern);
  }
});
