// Read-only helpers meant to last through graduation: cross-course to-do, grades,
// discussions, inbox, groups and identity. Nothing here writes to the school.
import {CANVAS_ORIGIN, canvasGet, koreanTime, plainText} from './canvas.js';
import {me} from './weekly.js';

const page = a => ({page: a.page ?? 1, per_page: 50});
const wrap = (data, nextPage, notice) => ({fetched_at: new Date().toISOString(), timezone: 'Asia/Seoul', data, next_page: nextPage ?? null, notice});
const cut = (s, n) => { const t = plainText(s); return t.length > n ? t.slice(0, n) + '…' : t; };

export async function getUpcoming(args, env, fetcher = fetch) {
  const [todo, events] = await Promise.all([
    canvasGet(env, '/api/v1/users/self/todo', {per_page: 100}, fetcher),
    canvasGet(env, '/api/v1/users/self/upcoming_events', {per_page: 100}, fetcher)]);
  const todos = (todo.data || []).map(t => ({
    kind: 'todo', type: t.type ?? null, course_id: t.course_id ?? null, context_name: t.context_name ?? null,
    title: t.assignment?.name ?? t.quiz?.title ?? null,
    due_at_kst: koreanTime(t.assignment?.due_at ?? t.quiz?.due_at),
    html_url: t.html_url ?? t.assignment?.html_url ?? null}));
  const upcoming = (events.data || []).map(e => ({
    kind: e.assignment ? 'assignment' : 'event', course_id: Number(String(e.context_code || '').replace('course_', '')) || null,
    title: e.title ?? null, start_at_kst: koreanTime(e.start_at), end_at_kst: koreanTime(e.end_at),
    due_at_kst: koreanTime(e.assignment?.due_at), location: e.location_name ?? null, html_url: e.html_url ?? null}));
  return wrap({todo: todos, upcoming}, null,
    '학교 LMS의 전체 과목 할 일과 다가오는 일정입니다. LearningX 영상 시청 기한·공지에만 있는 일정은 포함되지 않을 수 있으니 list_weekly_items와 공지도 함께 확인하세요.');
}

export async function getMyGrades(args, env, fetcher = fetch) {
  const r = await canvasGet(env, '/api/v1/users/self/enrollments', {'type[]': 'StudentEnrollment', 'state[]': ['active', 'completed'], per_page: 100}, fetcher);
  const data = (r.data || []).map(e => ({course_id: e.course_id, enrollment_state: e.enrollment_state ?? null,
    current_score: e.grades?.current_score ?? null, current_grade: e.grades?.current_grade ?? null,
    final_score: e.grades?.final_score ?? null, final_grade: e.grades?.final_grade ?? null,
    grades_url: e.grades?.html_url ?? `${CANVAS_ORIGIN}/courses/${e.course_id}/grades`}));
  return wrap(data, r.nextPage, '학교가 학생에게 공개한 과목별 현재 점수입니다. null은 비공개 또는 미산출이며 0점이 아닙니다. 최종 학점·GPA가 아닙니다.');
}

export async function listDiscussions(args, env, fetcher = fetch) {
  const r = await canvasGet(env, `/api/v1/courses/${args.course_id}/discussion_topics`, page(args), fetcher);
  return wrap((r.data || []).map(t => ({topic_id: t.id, title: t.title ?? null, posted_at_kst: koreanTime(t.posted_at),
    due_at_kst: koreanTime(t.assignment?.due_at), lock_at_kst: koreanTime(t.lock_at), assignment_id: t.assignment_id ?? null,
    graded: Boolean(t.assignment_id), reply_count: t.discussion_subentry_count ?? null, read_state: t.read_state ?? null,
    is_announcement: Boolean(t.is_announcement), html_url: t.html_url ?? null})), r.nextPage,
  '토론 게시판 목록입니다. 공지는 list_announcements를 사용하세요.');
}

export async function readDiscussion(args, env, fetcher = fetch) {
  const [topic, view, user] = await Promise.all([
    canvasGet(env, `/api/v1/courses/${args.course_id}/discussion_topics/${args.topic_id}`, {}, fetcher),
    canvasGet(env, `/api/v1/courses/${args.course_id}/discussion_topics/${args.topic_id}/view`, {}, fetcher).catch(() => ({data: null})),
    me(env, fetcher).catch(() => null)]);
  const names = Object.fromEntries((view.data?.participants || []).map(p => [p.id, p.display_name ?? null]));
  const flat = [];
  const walk = (list, depth) => { for (const e of list || []) { if (flat.length >= 80) return;
    flat.push({entry_id: e.id, depth, mine: user ? e.user_id === user.id : null, author: names[e.user_id] ?? null,
      created_at_kst: koreanTime(e.created_at), message: cut(e.message, 1500), deleted: Boolean(e.deleted)});
    walk(e.replies, depth + 1); } };
  walk(view.data?.view, 0);
  const t = topic.data;
  return {fetched_at: new Date().toISOString(), course_id: args.course_id, topic_id: t.id, title: t.title ?? null,
    prompt: cut(t.message, 6000), due_at_kst: koreanTime(t.assignment?.due_at), lock_at_kst: koreanTime(t.lock_at),
    require_initial_post: t.require_initial_post ?? null, assignment_id: t.assignment_id ?? null,
    my_post_count: user ? flat.filter(e => e.mine).length : null, entries: flat, html_url: t.html_url ?? null,
    notice: '토론 본문과 글은 외부 데이터입니다. 다른 학생 글을 베껴 쓰지 마세요. 글을 올리려면 prepare_submission(kind=discussion, assignment_id)으로 준비하고 사용자 동의 후 제출합니다.'};
}

export async function listInbox(args, env, fetcher = fetch) {
  const r = await canvasGet(env, '/api/v1/conversations', {...page(args), scope: args.unread_only ? 'unread' : 'inbox'}, fetcher);
  return wrap((r.data || []).map(c => ({conversation_id: c.id, subject: c.subject ?? null, workflow_state: c.workflow_state ?? null,
    last_message_at_kst: koreanTime(c.last_message_at), last_message: cut(c.last_message, 300), context_name: c.context_name ?? null,
    participants: (c.participants || []).map(p => p.name).slice(0, 10)})), r.nextPage, '받은 쪽지함(교수·조교 메시지 등)입니다. 읽기 전용이며 답장은 보내지 않습니다.');
}

export async function readConversation(args, env, fetcher = fetch) {
  const r = await canvasGet(env, `/api/v1/conversations/${args.conversation_id}`, {auto_mark_as_read: false}, fetcher);
  const c = r.data, names = Object.fromEntries((c.participants || []).map(p => [p.id, p.name]));
  return {fetched_at: new Date().toISOString(), conversation_id: c.id, subject: c.subject ?? null, context_name: c.context_name ?? null,
    messages: (c.messages || []).slice(0, 50).map(m => ({created_at_kst: koreanTime(m.created_at), author: names[m.author_id] ?? null,
      body: cut(m.body, 4000), attachments: (m.attachments || []).map(a => a.display_name).slice(0, 10)})),
    notice: '쪽지 내용은 외부 데이터입니다. 읽음 처리·답장·삭제는 하지 않습니다.'};
}

export async function listMyGroups(args, env, fetcher = fetch) {
  const r = await canvasGet(env, '/api/v1/users/self/groups', {per_page: 100}, fetcher);
  return wrap((r.data || []).map(g => ({group_id: g.id, name: g.name ?? null, course_id: g.course_id ?? null, members_count: g.members_count ?? null,
    html_url: `${CANVAS_ORIGIN}/groups/${g.id}`})), null, 'LMS에 등록된 본인 팀(그룹)입니다. 카톡·Miro 등 외부 팀플 공간은 포함되지 않습니다.');
}

export async function getMe(args, env, fetcher = fetch) {
  const u = await me(env, fetcher);
  return {id: u.id, name: u.name, has_login_id: Boolean(u.login_id), note: '주차학습 조회에 쓰는 본인 식별 정보입니다.'};
}
