// Download links and confirmed submissions (v1.5.0).
// Every school write passes through one of two human checkpoints:
//  - file uploads: the owner picks files and presses "제출" on a one-time page;
//  - text / discussion: the AI shows a preview, the owner agrees, then confirm_submission runs.
import {CANVAS_ORIGIN, canvasGet, koreanTime, plainText, parseCanvasJSON} from './canvas.js';
import {downloadMaterial} from './materials.js';
import {downloadLearningXMaterial} from './learningx.js';
import {weeklyFile} from './weekly.js';

const DL_TTL = 10 * 60;          // download link lifetime (seconds)
const UPLOAD_TTL = 30 * 60;      // upload page lifetime
const PENDING_TTL = 15 * 60;     // text/discussion confirmation lifetime
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // per submission, all files together
export const MAX_UPLOAD_FILES = 5;
export const MAX_TEXT_CHARS = 60000;

const idOK = n => Number.isSafeInteger(n) && n > 0;
const tokenOK = t => typeof t === 'string' && /^[A-Za-z0-9_-]{32,64}$/.test(t);
function newToken() {
  const b = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const kst = seconds => koreanTime(new Date(Date.now() + seconds * 1000).toISOString());
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

async function kvGet(env, key) { const raw = await env.OAUTH_KV.get(key); return raw ? JSON.parse(raw) : null; }
async function kvPut(env, key, value, ttl) { await env.OAUTH_KV.put(key, JSON.stringify(value), {expirationTtl: ttl}); }
// Single use: read then delete before acting so a replay cannot submit twice.
async function kvTake(env, key) { const v = await kvGet(env, key); if (v) await env.OAUTH_KV.delete(key); return v; }

// ---------- school writes (allow-listed paths only) ----------
const WRITE_PATHS = [
  /^\/api\/v1\/courses\/[1-9]\d*\/assignments\/[1-9]\d*\/submissions\/self\/files$/,
  /^\/api\/v1\/courses\/[1-9]\d*\/assignments\/[1-9]\d*\/submissions$/,
  /^\/api\/v1\/courses\/[1-9]\d*\/discussion_topics\/[1-9]\d*\/entries$/,
];
async function canvasPost(env, path, form, fetcher = fetch) {
  if (!WRITE_PATHS.some(re => re.test(path))) throw new Error('허용되지 않은 학교 쓰기 경로입니다.');
  if (!env.CANVAS_TOKEN) throw new Error('서버에 CANVAS_TOKEN을 설정해야 합니다.');
  const body = new URLSearchParams();
  for (const [k, v] of form) body.append(k, String(v));
  let r;
  try {
    r = await fetcher(new URL(path, CANVAS_ORIGIN).href, {method: 'POST', redirect: 'manual', body,
      headers: {Authorization: `Bearer ${env.CANVAS_TOKEN}`, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded'},
      signal: AbortSignal.timeout(30000)});
  } catch { throw new Error('학교 서버 연결이 실패하거나 30초를 초과했습니다.'); }
  if (r.status >= 300 && r.status < 400) throw new Error('학교 서버가 다른 주소로 이동을 요청했습니다. 제출하지 않았습니다.');
  if (r.status === 401 || r.status === 403) throw new Error(`학교가 이 쓰기 요청을 거절했습니다(HTTP ${r.status}). 과제가 잠겼거나 학교 토큰에 쓰기 권한이 없을 수 있습니다.`);
  if (!r.ok) throw new Error(`학교 API 쓰기 오류: HTTP ${r.status}`);
  try { return parseCanvasJSON(await r.text()); } catch { throw new Error('학교 서버 응답을 읽지 못했습니다. 실제 제출 여부를 LMS에서 확인하세요.'); }
}

async function loadAssignment(env, courseId, assignmentId, fetcher) {
  const {data: a} = await canvasGet(env, `/api/v1/courses/${courseId}/assignments/${assignmentId}`, {'include[]': 'submission'}, fetcher);
  if (!a || a.id !== assignmentId) throw new Error('학교가 반환한 과제 ID가 요청과 다릅니다.');
  return a;
}
function assertOpen(a) {
  if (a.locked_for_user) throw new Error('이 과제는 지금 잠겨 있어 제출할 수 없습니다(기간 전·후 또는 비공개).');
  if (a.lock_at && Date.parse(a.lock_at) <= Date.now()) throw new Error('제출 마감(잠금) 시간이 지났습니다.');
  if (a.is_quiz_assignment || (a.submission_types || []).includes('online_quiz')) throw new Error('퀴즈·시험은 이 도구로 응시하거나 제출하지 않습니다.');
}
function summary(a, courseId) {
  return {course_id: courseId, assignment_id: a.id, name: a.name, due_at_kst: koreanTime(a.due_at), lock_at_kst: koreanTime(a.lock_at),
    submission_types: a.submission_types || [], allowed_extensions: a.allowed_extensions || [],
    current_submission: a.submission ? {workflow_state: a.submission.workflow_state || null, submitted_at_kst: koreanTime(a.submission.submitted_at), attempt: a.submission.attempt ?? null} : null,
    html_url: `${CANVAS_ORIGIN}/courses/${courseId}/assignments/${a.id}`};
}

// ---------- tools ----------
export async function createDownloadLink(args, env) {
  const hasFile = idOK(args.file_id), hasRes = idOK(args.resource_id);
  const hasContent = typeof args.content_id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(args.content_id);
  if (!idOK(args.course_id) || [hasFile, hasRes, hasContent].filter(Boolean).length !== 1) throw new Error('course_id와 함께 file_id(Canvas 파일), resource_id(LearningX 자료실), content_id(주차학습 파일) 중 하나만 지정하세요.');
  const token = newToken();
  await kvPut(env, `act:dl:${token}`, hasFile ? {kind: 'canvas', course_id: args.course_id, file_id: args.file_id}
    : hasRes ? {kind: 'learningx', course_id: args.course_id, resource_id: args.resource_id}
    : {kind: 'weekly', course_id: args.course_id, content_id: args.content_id}, DL_TTL);
  return {download_url: `${env.PUBLIC_URL}/dl/${token}`, expires_at_kst: kst(DL_TTL),
    note: '10분 동안 열 수 있는 개인 다운로드 링크입니다. 누르면 학교 권한을 다시 확인한 뒤 원본 파일(8 MiB 이하)을 내려받습니다. 링크를 다른 사람에게 공유하지 마세요.'};
}

export async function prepareSubmission(args, env, fetcher = fetch) {
  if (!idOK(args.course_id) || !idOK(args.assignment_id)) throw new Error('올바른 course_id와 assignment_id가 필요합니다.');
  const a = await loadAssignment(env, args.course_id, args.assignment_id, fetcher);
  assertOpen(a);
  const types = a.submission_types || [];
  const info = summary(a, args.course_id);
  if (args.kind === 'file') {
    if (!types.includes('online_upload')) throw new Error(`이 과제는 파일 업로드 제출을 받지 않습니다. 제출 방식: ${types.join(', ') || '없음'}`);
    const token = newToken();
    await kvPut(env, `act:up:${token}`, {course_id: args.course_id, assignment_id: a.id, name: a.name, due_at: a.due_at, allowed_extensions: a.allowed_extensions || []}, UPLOAD_TTL);
    return {status: 'awaiting_owner_upload', assignment: info, upload_page_url: `${env.PUBLIC_URL}/submit/${token}`, expires_at_kst: kst(UPLOAD_TTL),
      next_step: '사용자에게 이 링크를 전달하세요. 사용자가 페이지에서 파일을 고르고 직접 "제출"을 눌러야 제출됩니다. 이 도구는 아직 아무것도 제출하지 않았습니다.'};
  }
  const text = String(args.text ?? '').trim();
  if (!text) throw new Error('제출할 text가 비어 있습니다.');
  if (text.length > MAX_TEXT_CHARS) throw new Error(`본문이 너무 깁니다(최대 ${MAX_TEXT_CHARS}자).`);
  let pending;
  if (args.kind === 'text') {
    if (!types.includes('online_text_entry')) throw new Error(`이 과제는 텍스트 입력 제출을 받지 않습니다. 제출 방식: ${types.join(', ') || '없음'}`);
    pending = {kind: 'text', course_id: args.course_id, assignment_id: a.id, name: a.name, text};
  } else if (args.kind === 'discussion') {
    const topicId = a.discussion_topic?.id;
    if (!types.includes('discussion_topic') || !idOK(topicId)) throw new Error('이 과제는 토론 게시판 과제가 아닙니다.');
    pending = {kind: 'discussion', course_id: args.course_id, assignment_id: a.id, topic_id: topicId, name: a.name, text};
  } else throw new Error('kind는 file, text, discussion 중 하나여야 합니다.');
  const token = newToken();
  await kvPut(env, `act:pend:${token}`, pending, PENDING_TTL);
  return {status: 'awaiting_owner_confirmation', assignment: info, kind: pending.kind,
    preview: {characters: text.length, first_500_chars: text.slice(0, 500)},
    confirm_token: token, expires_at_kst: kst(PENDING_TTL),
    next_step: '아직 제출하지 않았습니다. 사용자에게 과목·과제 이름과 미리보기를 보여주고, 사용자가 명시적으로 "제출해"라고 답한 경우에만 confirm_submission을 호출하세요.'};
}

export async function confirmSubmission(args, env, fetcher = fetch) {
  if (!tokenOK(args.confirm_token)) throw new Error('올바른 confirm_token이 필요합니다.');
  const p = await kvTake(env, `act:pend:${args.confirm_token}`);
  if (!p) throw new Error('확인 요청이 만료됐거나 이미 사용됐습니다. prepare_submission부터 다시 하세요. (제출하지 않았습니다)');
  const a = await loadAssignment(env, p.course_id, p.assignment_id, fetcher);
  assertOpen(a);
  const html = '<p>' + esc(p.text).replace(/\r?\n\r?\n/g, '</p><p>').replace(/\r?\n/g, '<br>') + '</p>';
  if (p.kind === 'text') {
    const s = await canvasPost(env, `/api/v1/courses/${p.course_id}/assignments/${p.assignment_id}/submissions`,
      [['submission[submission_type]', 'online_text_entry'], ['submission[body]', html]], fetcher);
    return {status: 'submitted', kind: 'text', assignment: p.name, workflow_state: s.workflow_state ?? null, submitted_at_kst: koreanTime(s.submitted_at), attempt: s.attempt ?? null,
      check_url: `${CANVAS_ORIGIN}/courses/${p.course_id}/assignments/${p.assignment_id}`};
  }
  const e = await canvasPost(env, `/api/v1/courses/${p.course_id}/discussion_topics/${p.topic_id}/entries`, [['message', html]], fetcher);
  return {status: 'posted', kind: 'discussion', assignment: p.name, entry_id: e.id ?? null, created_at_kst: koreanTime(e.created_at),
    check_url: `${CANVAS_ORIGIN}/courses/${p.course_id}/discussion_topics/${p.topic_id}`};
}

// ---------- browser routes ----------
function page(title, body, status = 200) {
  return new Response(`<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><body><main><h1>${esc(title)}</h1>${body}</main></body></html>`,
    {status, headers: {'Content-Type': 'text/html; charset=utf-8'}});
}
function contentDisposition(name) {
  const safe = String(name || 'file').replace(/[\r\n"\\/]/g, '_').slice(0, 200);
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(safe)}`;
}

export async function handleDownload(token, env, fetcher = fetch) {
  if (!tokenOK(token)) return page('다운로드 링크 오류', '<p>링크 형식이 올바르지 않습니다.</p>', 404);
  const t = await kvGet(env, `act:dl:${token}`);
  if (!t) return page('다운로드 링크 만료', '<p>링크가 만료됐습니다. 대화에서 다운로드 링크를 다시 요청하세요.</p>', 410);
  try {
    const {bytes, metadata} = t.kind === 'canvas'
      ? await downloadMaterial({course_id: t.course_id, file_id: t.file_id}, env, fetcher)
      : t.kind === 'weekly' ? await weeklyFile({course_id: t.course_id, content_id: t.content_id}, env, fetcher)
      : await downloadLearningXMaterial({course_id: t.course_id, resource_id: t.resource_id}, env, fetcher);
    return new Response(bytes, {headers: {'Content-Type': metadata.content_type || 'application/octet-stream',
      'Content-Disposition': contentDisposition(metadata.filename), 'Content-Length': String(bytes.length)}});
  } catch (error) {
    return page('다운로드 실패', `<p>${esc(error.message)}</p>`, 502);
  }
}

async function uploadOne(env, t, file, fetcher) {
  const init = await canvasPost(env, `/api/v1/courses/${t.course_id}/assignments/${t.assignment_id}/submissions/self/files`,
    [['name', file.name], ['size', file.size], ['content_type', file.type || 'application/octet-stream'], ['on_duplicate', 'rename']], fetcher);
  let up;
  try { up = new URL(init.upload_url); } catch { throw new Error('학교가 업로드 주소를 주지 않았습니다.'); }
  if (up.protocol !== 'https:' || up.username || up.password) throw new Error('학교 업로드 주소 형식이 안전하지 않습니다.');
  const form = new FormData();
  for (const [k, v] of Object.entries(init.upload_params || {})) form.append(k, String(v));
  form.append(init.file_param || 'file', file, file.name);
  // The school token is never sent to the upload host; upload_params carry the one-time authorization.
  let r;
  try { r = await fetcher(up.href, {method: 'POST', body: form, redirect: 'manual', signal: AbortSignal.timeout(60000)}); }
  catch { throw new Error(`${file.name}: 파일 업로드 연결이 실패하거나 60초를 초과했습니다.`); }
  if ([301, 302, 303].includes(r.status)) {
    const loc = r.headers.get('Location'); await r.body?.cancel();
    let next; try { next = new URL(loc, up); } catch { throw new Error(`${file.name}: 업로드 확인 주소가 올바르지 않습니다.`); }
    const sameSchool = next.origin === CANVAS_ORIGIN && /^\/api\/v1\/files\/[1-9]\d*\/create_success$/.test(next.pathname);
    if (!sameSchool) throw new Error(`${file.name}: 업로드 확인 주소가 학교 주소가 아니라 중단했습니다.`);
    try { r = await fetcher(next.href, {method: 'GET', redirect: 'manual', headers: {Authorization: `Bearer ${env.CANVAS_TOKEN}`, Accept: 'application/json'}, signal: AbortSignal.timeout(30000)}); }
    catch { throw new Error(`${file.name}: 업로드 확인 연결이 실패했습니다.`); }
  }
  if (!r.ok) throw new Error(`${file.name}: 파일 업로드 실패(HTTP ${r.status}).`);
  let data; try { data = parseCanvasJSON(await r.text()); } catch { throw new Error(`${file.name}: 업로드 응답을 읽지 못했습니다.`); }
  // Some storage back ends answer 201 with only a location to the new Canvas file.
  const id = idOK(data.id) ? data.id : Number(String(data.location || r.headers.get('Location') || '').match(/\/files\/([1-9]\d*)/)?.[1]);
  if (!idOK(id)) throw new Error(`${file.name}: 업로드한 파일 ID를 받지 못했습니다.`);
  return id;
}

export async function handleSubmitPage(token, req, env, fetcher = fetch) {
  if (!tokenOK(token)) return page('제출 링크 오류', '<p>링크 형식이 올바르지 않습니다.</p>', 404);
  const key = `act:up:${token}`;
  if (req.method === 'GET') {
    const t = await kvGet(env, key);
    if (!t) return page('제출 링크 만료', '<p>링크가 만료됐거나 이미 사용됐습니다. 대화에서 다시 요청하세요.</p>', 410);
    const ext = t.allowed_extensions?.length ? `<p>허용 확장자: ${esc(t.allowed_extensions.join(', '))}</p>` : '';
    return page('과제 파일 제출', `<p>과제: <strong>${esc(t.name)}</strong></p><p>마감: ${esc(koreanTime(t.due_at) || '없음')}</p>${ext}
      <p>파일은 최대 ${MAX_UPLOAD_FILES}개, 합계 25 MiB까지입니다. <strong>"제출"을 누르면 학교 LMS에 바로 제출됩니다.</strong></p>
      <form method="post" enctype="multipart/form-data" action="/submit/${esc(token)}">
      <p><input type="file" name="files" multiple required></p>
      <p><label><input type="checkbox" name="confirm" value="yes" required> 위 과제에 이 파일을 제출하는 것이 맞습니다</label></p>
      <p><button type="submit">제출</button></p></form>`);
  }
  if (req.method !== 'POST') return new Response('Method not allowed', {status: 405});
  if (req.headers.get('Origin') !== new URL(req.url).origin) return page('제출 거부', '<p>다른 사이트에서 보낸 요청이라 거부했습니다.</p>', 403);
  if (Number(req.headers.get('Content-Length') || 0) > MAX_UPLOAD_BYTES + 1024 * 1024) return page('파일이 너무 큼', '<p>합계 25 MiB 이하로 줄여주세요. 제출하지 않았습니다.</p>', 413);
  let form; try { form = await req.formData(); } catch { return page('제출 실패', '<p>파일을 읽지 못했습니다. 제출하지 않았습니다.</p>', 400); }
  if (form.get('confirm') !== 'yes') return page('제출 취소', '<p>확인란을 체크하지 않아 제출하지 않았습니다.</p>', 400);
  const files = form.getAll('files').filter(f => typeof f === 'object' && f && f.size > 0);
  if (!files.length) return page('제출 실패', '<p>선택한 파일이 없습니다. 제출하지 않았습니다.</p>', 400);
  if (files.length > MAX_UPLOAD_FILES || files.reduce((s, f) => s + f.size, 0) > MAX_UPLOAD_BYTES) return page('파일이 너무 많거나 큼', `<p>최대 ${MAX_UPLOAD_FILES}개, 합계 25 MiB입니다. 제출하지 않았습니다.</p>`, 413);
  const t = await kvTake(env, key);
  if (!t) return page('제출 링크 만료', '<p>링크가 만료됐거나 이미 사용됐습니다. 제출하지 않았습니다.</p>', 410);
  const allowed = (t.allowed_extensions || []).map(x => String(x).toLowerCase());
  const bad = allowed.length ? files.filter(f => !allowed.includes(String(f.name).split('.').pop().toLowerCase())) : [];
  if (bad.length) return page('허용되지 않은 파일 형식', `<p>${esc(bad.map(f => f.name).join(', '))}은(는) 이 과제에 낼 수 없습니다. 제출하지 않았습니다. 대화에서 링크를 다시 요청하세요.</p>`, 400);
  try {
    const a = await loadAssignment(env, t.course_id, t.assignment_id, fetcher);
    assertOpen(a);
    const ids = [];
    for (const f of files) ids.push(await uploadOne(env, t, f, fetcher));
    const s = await canvasPost(env, `/api/v1/courses/${t.course_id}/assignments/${t.assignment_id}/submissions`,
      [['submission[submission_type]', 'online_upload'], ...ids.map(id => ['submission[file_ids][]', id])], fetcher);
    return page('제출 완료', `<p><strong>${esc(t.name)}</strong>에 파일 ${files.length}개를 제출했습니다.</p>
      <p>상태: ${esc(s.workflow_state || '확인 필요')} · 제출 시각: ${esc(koreanTime(s.submitted_at) || '확인 필요')}</p>
      <p><a href="${CANVAS_ORIGIN}/courses/${t.course_id}/assignments/${t.assignment_id}">LMS에서 확인하기</a></p>`);
  } catch (error) {
    return page('제출 실패', `<p>${esc(error.message)}</p><p>LMS에서 실제 제출 여부를 꼭 확인하세요. 다시 내려면 대화에서 새 링크를 요청하세요.</p>`, 502);
  }
}

export {plainText};
