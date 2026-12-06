import {runTool} from './canvas.js';

async function fingerprint(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2,'0')).join('');
}
async function allPages(name, courseId, env, fetcher) {
  const items = [], seen = new Set();
  let page = 1;
  for (let count = 0; count < 10; count++) {
    if (seen.has(page)) throw new Error('반복된 페이지 링크입니다. 변경 기준은 갱신하지 않았습니다.');
    seen.add(page);
    const result = await runTool(name, {course_id:courseId,page}, env, fetcher);
    items.push(...result.data);
    if (!result.has_more) return items;
    page = result.next_page;
  }
  throw new Error('변경 확인은 항목 종류별 500개까지 지원합니다. 전체 조회가 끝나지 않아 기준을 갱신하지 않았습니다.');
}
export async function checkCourseChanges(args, env, fetcher=fetch) {
  if (!Number.isSafeInteger(args.course_id) || args.course_id <= 0 || !['manual','notifications'].includes(args.channel || 'manual')) throw new Error('잘못된 조회 대상입니다.');
  const key = `lms-snapshot:v1:${args.channel || 'manual'}:${args.course_id}`;
  // All reads must succeed before advancing the baseline. A failed endpoint
  // must never be misreported as every item having disappeared.
  const assignments = await allPages('list_assignments',args.course_id,env,fetcher);
  const announcements = await allPages('list_announcements',args.course_id,env,fetcher);
  const records = [];
  for (const item of assignments) {
    const summary = {kind:'assignment',id:item.id,title:item.name,html_url:item.html_url,due_at_kst:item.due_at_kst,
      lock_at_kst:item.lock_at_kst,submission_state:item.my_submission?.workflow_state ?? null,
      submitted_at_kst:item.my_submission?.submitted_at_kst ?? null,score:item.my_submission?.score ?? null};
    records.push({...summary,hash:await fingerprint({...summary,description:item.description})});
  }
  for (const item of announcements) {
    const summary = {kind:'announcement',id:item.id,title:item.title,html_url:item.html_url,posted_at_kst:item.posted_at_kst};
    records.push({...summary,hash:await fingerprint({...summary,message:item.message})});
  }
  const current = {schema:1,checked_at:new Date().toISOString(),records};
  const payload = JSON.stringify(current);
  if (new TextEncoder().encode(payload).length > 250000) throw new Error('변경 기준이 저장 한도를 넘었습니다. 기존 기준을 유지합니다.');
  const raw = await env.OAUTH_KV.get(key);
  const previous = raw ? JSON.parse(raw) : null;
  if (previous && (previous.schema !== 1 || !Array.isArray(previous.records))) throw new Error('변경 기준 형식이 올바르지 않습니다. 기존 기준을 유지합니다.');
  const prior = new Map((previous?.records || []).map(x=>[`${x.kind}:${x.id}`,x]));
  const changes=[];
  if (previous) for (const record of records) {
    const old = prior.get(`${record.kind}:${record.id}`);
    const {hash,...after}=record;
    if (!old) changes.push({type:'newly_observed',after});
    else if (old.hash !== hash) {
      const {hash:oldHash,...before}=old;
      changes.push({type:'changed',before,after,content_or_fields_changed:true});
    }
  }
  await env.OAUTH_KV.put(key,payload,{expirationTtl:60*24*60*60});
  return {fetched_at:current.checked_at,timezone:'Asia/Seoul',course_id:args.course_id,channel:args.channel || 'manual',
    baseline_created:!previous,previous_checked_at:previous?.checked_at ?? null,changes,
    checked_counts:{assignments:assignments.length,announcements:announcements.length},
    note: '학교에는 GET 조회만 수행하고 개인 Worker KV의 비교 기준만 갱신했습니다. 첫 조회는 기준 저장이며 변경 없음의 증거가 아닙니다. 신규 관측은 새 게시 확정이 아닙니다. 공지는 최근 30일만 비교하며 목록에서 사라진 항목을 삭제로 단정하지 않습니다. 한 채널의 동시 실행은 피하세요.'};
}
