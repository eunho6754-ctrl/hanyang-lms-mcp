import {CANVAS_ORIGIN, plainText} from './canvas.js';
import {boundedBytes, MAX_FILE_BYTES, readDownloadedMaterial, readDownloadedMaterialImages} from './materials.js';
import {learningXAuth} from './learningx-auth.js';

const CMS = 'https://hycms.hanyang.ac.kr';
const positiveId = value => Number.isSafeInteger(value) && value > 0;
const contentId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
// LearningX's observed resources_db returns published:false even for the six
// visible student resources. It is not Canvas's publication/authorization flag.
const denied = row => row.locked_for_user === true || row.hidden_for_user === true;

// Mint LearningX Bearer credentials through the school's official Canvas LTI
// launch. The resources APIs never receive a Canvas token or browser cookie.
export async function api(path,courseId,env,fetcher=fetch) {
  let token=await learningXAuth(courseId,env,fetcher);
  let response;
  for(let attempt=0;attempt<2;attempt++) {
  try {
    response = await fetcher(CANVAS_ORIGIN+'/learningx/api/v1/'+path,{
      method:'GET', redirect:'manual', credentials:'omit', signal:AbortSignal.timeout(25000),
      headers:{Authorization:`Bearer ${token}`,Accept:'application/json'}});
  } catch {throw new Error('LearningX 연결이 실패하거나 25초를 초과했습니다.');}
  // The school returns 400 for an invalid JWT, not only 401. Retry once with
  // a fresh launch; never retry permission denials, rate limits or server errors.
  if(attempt===0&&[400,401].includes(response.status)) {
    await response.body?.cancel();
    token=await learningXAuth(courseId,env,fetcher,token);continue;
  }
  break;
  }
  if(!response.ok) {
    await response.body?.cancel();
    throw new Error(`LearningX 조회 실패: HTTP ${response.status}. 자동 인증 후에도 학교가 요청을 거절했습니다. 과목 접근 권한과 학교 서비스 상태를 확인하세요.`);
  }
  try {
    const bytes=await boundedBytes(response,2*1024*1024);
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {throw new Error('LearningX JSON 응답을 읽지 못했습니다. 로그인 화면 또는 응답 크기를 확인하세요.');}
}

async function resources(courseId,env,fetcher) {
  if(!positiveId(courseId))throw new Error('올바른 과목 ID가 필요합니다.');
  const rows=await api(`courses/${courseId}/resources_db`,courseId,env,fetcher);
  if(!Array.isArray(rows)||rows.length>10000)throw new Error('지원하지 않는 LearningX 자료 목록 형식입니다.');
  return rows.filter(row=>row && positiveId(row.resource_id) && !denied(row) &&
    (row.course_id == null || Number(row.course_id)===courseId));
}

export async function listLearningXResources(args,env,fetcher=fetch) {
  const page=args.page??1;
  if(!positiveId(page)||page>1000)throw new Error('페이지 범위가 올바르지 않습니다.');
  let rows=await resources(args.course_id,env,fetcher);
  const search=String(args.search_term||'').trim().toLocaleLowerCase();
  if(search)rows=rows.filter(row=>(String(row.title||'')+' '+String(row.commons_content?.file_name||'')).toLocaleLowerCase().includes(search));
  return {fetched_at:new Date().toISOString(),course_id:args.course_id,source:'learningx',authentication:'canvas_sessionless',
    total:rows.length,data:rows.slice((page-1)*50,page*50).map(row=>({
      resource_id:row.resource_id,title:plainText(row.title),
      content_id:row.commons_content?.content_id??null,content_type:row.commons_content?.content_type??null,
      filename:row.commons_content?.file_name??null,
      downloadable:contentId(row.commons_content?.content_id)&&['file','pdf'].includes(row.commons_content?.content_type),
      source_url:`${CANVAS_ORIGIN}/courses/${args.course_id}/external_tools/3`})),
    next_page:page*50<rows.length?page+1:null,
    notice:'LearningX 강의자료실 목록입니다. 파일 본문은 아직 읽지 않았습니다. resource_id는 Canvas file_id와 다릅니다. 출석·시청률을 나타내지 않습니다.'};
}

function downloadURL(value,env,expectedId,initial=false) {
  let url;try{url=new URL(value);}catch{throw new Error('LearningX 다운로드 주소 형식이 올바르지 않습니다.');}
  if(url.protocol!=='https:'||url.username||url.password||url.port||url.hash)throw new Error('안전한 HTTPS 다운로드 주소가 필요합니다.');
  if(initial) {
    if(url.origin!==CMS||url.pathname!=='/index.php'||
       url.searchParams.get('module')!=='xn_media_content2013'||
       !['dispXn_media_content2013DownloadContent','dispXn_media_content2013DownloadContent2'].includes(url.searchParams.get('act'))||
       url.searchParams.get('content_id')!==expectedId||
       (url.searchParams.get('act').endsWith('2')&&!url.searchParams.get('token'))) {
      throw new Error('학교가 반환한 LearningX 다운로드 경로 또는 콘텐츠 ID가 확인된 형식과 다릅니다.');
    }
  } else if(url.origin!==CMS) {
    const hosts=String(env.FILE_DOWNLOAD_HOSTS||'').split(',').map(x=>x.trim().toLowerCase());
    if(!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(url.hostname)||
       /(?:^|\.)(?:localhost|local|internal|invalid|test|example)$/.test(url.hostname)||!hosts.includes(url.hostname)) {
      throw new Error(`LearningX 파일 이동 호스트 확인이 필요합니다: ${url.hostname}. 실제 학교 저장소만 FILE_DOWNLOAD_HOSTS에 추가하세요.`);
    }
  }
  return url;
}

async function shareDownloadURL(detail,expectedId,env,fetcher) {
  if(detail?.content_id!==expectedId||detail.is_original_file_deleted===true)throw new Error('LearningX 파일 정보의 콘텐츠 ID 또는 원본 상태가 올바르지 않습니다.');
  if(Number(detail.original_file_length)>MAX_FILE_BYTES)throw new Error('LearningX 파일 크기가 8 MiB를 초과합니다.');
  let share;try{share=new URL(detail.share_url);}catch{throw new Error('학교에서 자료 공유 화면 주소를 제공하지 않았습니다.');}
  if(share.origin!==CMS||share.pathname!==`/em/${expectedId}`||share.username||share.password||share.port||share.search||share.hash)throw new Error('학교가 반환한 자료 공유 주소가 확인된 형식과 다릅니다.');
  // The API's CommonsCore2 services/download endpoint returned HTTP 500 in
  // the real diagnostic. Use the download link actually offered by this
  // resource's school share page. Read HTML only; never execute its scripts.
  let response;
  try{response=await fetcher(share.href,{method:'GET',redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(25000),headers:{Accept:'text/html'}});}
  catch{throw new Error('LearningX 자료 공유 화면 연결에 실패했습니다.');}
  if(!response.ok){await response.body?.cancel();throw new Error(`LearningX 자료 공유 화면 조회 실패: HTTP ${response.status}.`);}
  let html;try{html=new TextDecoder().decode(await boundedBytes(response,512*1024));}
  catch{throw new Error('LearningX 자료 공유 화면 응답을 읽지 못했습니다.');}
  const candidates=html.match(/https:\/\/hycms\.hanyang\.ac\.kr\/index\.php\?[^\s"'<>]+/g)||[];
  for(const candidate of candidates) {
    try{return downloadURL(candidate.replace(/&amp;/g,'&'),env,expectedId,true);}catch{/* Ignore unrelated page links. */}
  }
  throw new Error('학교 공유 화면에서 허용된 원본 다운로드 링크를 찾지 못했습니다. 로그인·다운로드 권한을 확인하세요.');
}

export async function downloadLearningXMaterial(args,env,fetcher=fetch) {
  if(!positiveId(args.resource_id))throw new Error('올바른 LearningX 자료 ID가 필요합니다.');
  const rows=await resources(args.course_id,env,fetcher);
  const row=rows.find(item=>item.resource_id===args.resource_id), info=row?.commons_content;
  if(!row||!contentId(info?.content_id))throw new Error('해당 과목에서 접근 가능한 LearningX 파일 자료를 찾지 못했습니다.');
  if(!['file','pdf'].includes(info.content_type))throw new Error('LearningX 파일·PDF 자료만 지원합니다. 동영상은 다운로드하지 않습니다.');
  const bytes=await downloadContentBytes(args.course_id,info.content_id,env,fetcher);
  return {bytes,metadata:{source:'learningx',authentication:'canvas_sessionless',course_id:args.course_id,resource_id:args.resource_id,
    content_id:info.content_id,filename:String(info.file_name||row.title||'자료'),display_name:plainText(row.title),
    downloaded_bytes:bytes.length,download_route:'commons_share_download',source_url:`${CANVAS_ORIGIN}/courses/${args.course_id}/external_tools/3`}};
}

// Download one LearningX commons file by content id. Callers must first prove the
// content belongs to a course the owner can see (resources_db or allcomponents_db).
export async function downloadContentBytes(courseId,contentIdValue,env,fetcher=fetch) {
  if(!contentId(contentIdValue))throw new Error('올바른 LearningX 콘텐츠 ID가 필요합니다.');
  const detail=await api('commons/contents?content_id='+encodeURIComponent(contentIdValue),courseId,env,fetcher);
  let url=await shareDownloadURL(detail?.result,contentIdValue,env,fetcher);
  const signal=AbortSignal.timeout(25000);
  for(let redirect=0;redirect<=3;redirect++) {
    let response;
    try {response=await fetcher(url.href,{method:'GET',redirect:'manual',credentials:'omit',signal,headers:{Accept:'application/octet-stream'}});}
    catch {throw new Error('LearningX 파일 다운로드 연결이 실패하거나 25초를 초과했습니다.');}
    if([301,302,303,307,308].includes(response.status)) {
      const location=response.headers.get('Location');await response.body?.cancel();
      if(!location||redirect===3)throw new Error('LearningX 파일 이동 응답이 올바르지 않습니다.');
      let target;try{target=new URL(location,url);}catch{throw new Error('LearningX 파일 이동 주소가 올바르지 않습니다.');}
      url=downloadURL(target.href,env,contentIdValue);continue;
    }
    if(!response.ok){await response.body?.cancel();throw new Error(`LearningX 파일 다운로드 실패: HTTP ${response.status}.`);}
    if(/text\/html/i.test(response.headers.get('Content-Type')||'')){await response.body?.cancel();throw new Error('LearningX 파일 대신 로그인 또는 오류 HTML을 받았습니다.');}
    let bytes;try{bytes=await boundedBytes(response,MAX_FILE_BYTES);}catch{throw new Error('LearningX 파일이 8 MiB를 초과하거나 응답을 완전히 읽지 못했습니다.');}
    if(!bytes.length||/^\s*(?:<!doctype html|<html)/i.test(new TextDecoder().decode(bytes.subarray(0,512))))throw new Error('LearningX 파일 대신 빈 응답 또는 HTML을 받았습니다.');
    return bytes;
  }
}

export async function readLearningXMaterial(args,env,fetcher=fetch) {
  return readDownloadedMaterial(args,await downloadLearningXMaterial(args,env,fetcher));
}
export async function readLearningXMaterialImages(args,env,fetcher=fetch) {
  return readDownloadedMaterialImages(args,await downloadLearningXMaterial(args,env,fetcher));
}
