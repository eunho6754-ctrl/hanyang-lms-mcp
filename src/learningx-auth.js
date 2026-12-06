import {Parser} from 'htmlparser2';
import {CANVAS_ORIGIN, parseCanvasJSON} from './canvas.js';
import {boundedBytes} from './materials.js';

const HOST = 'learning.hanyang.ac.kr';
const MAX_BODY = 2 * 1024 * 1024;
const caches = new WeakMap();
const fail = code => {throw new Error(`LearningX 자동 인증 실패 (${code}). CANVAS_TOKEN의 유효기간과 해당 과목 접근 권한을 확인하세요.`);};

// All signed launch URLs and POST fields come from Canvas. They never leave
// the exact school origin, appear in tool output, or enter persistent storage.
export function schoolURL(value, base=CANVAS_ORIGIN) {
  if(typeof value!=='string'||/[\\\x00-\x20]/.test(value))fail('destination');
  let url;try{url=new URL(value,base);}catch{fail('destination');}
  if(url.origin!==CANVAS_ORIGIN||url.username||url.password||url.hash)fail('destination');
  return url;
}

export function signedLaunchForm(html,base) {
  const forms=[];let current=null;
  const parser=new Parser({
    onopentag(name,attrs) {
      if(name==='form') {if(current)fail('nested_form');current={attrs,fields:[]};forms.push(current);}
      if(name==='input'&&current&&attrs.type?.toLowerCase()==='hidden'&&attrs.name) {
        if('disabled' in attrs||attrs.form)fail('unsupported_form');
        current.fields.push([attrs.name,attrs.value??'']);
        if(current.fields.length>150)fail('form_size');
      }
    },
    onclosetag(name){if(name==='form')current=null;}
  },{decodeEntities:true});
  parser.end(html);
  const matches=[];
  for(const form of forms) {
    const fields=new Map(form.fields);
    if(form.attrs.method?.toLowerCase()!=='post'||fields.get('lti_message_type')!=='basic-lti-launch-request')continue;
    if(!fields.get('oauth_signature')||!fields.get('oauth_consumer_key')||fields.size!==form.fields.length)fail('unsigned_form');
    const url=schoolURL(form.attrs.action,base);
    if(!url.pathname.startsWith('/learningx/')||url.pathname.includes('%')||/progress|submit|grade|attendance/i.test(url.pathname))fail('launch_action');
    matches.push({url,body:new URLSearchParams(form.fields).toString()});
  }
  if(matches.length!==1)fail('launch_form');
  return matches[0];
}

// Small, transient, exact-host jar. No browser cookies and no parent-domain
// cookies are imported. Respect cookie paths, deletion and expiry on redirects.
class SchoolCookies {
  values=new Map();
  accept(headers,url) {
    const lines=typeof headers.getSetCookie==='function'?headers.getSetCookie():headers.getAll('Set-Cookie');
    for(const line of lines) {
      const [pair,...parts]=line.split(';'), equals=pair.indexOf('=');
      if(equals<1)continue;
      const name=pair.slice(0,equals).trim(),value=pair.slice(equals+1).trim();
      if(!/^[\w-]+$/.test(name)||/[\s;,]/.test(value)||value.length>8192)continue;
      const attrs=new Map(parts.map(part=>{const i=part.indexOf('=');return i<0?[part.trim().toLowerCase(),'']:[part.slice(0,i).trim().toLowerCase(),part.slice(i+1).trim()];}));
      if(attrs.has('domain')&&attrs.get('domain').replace(/^\./,'').toLowerCase()!==HOST)continue;
      const path=attrs.get('path')?.startsWith('/')?attrs.get('path'):(url.pathname.slice(0,url.pathname.lastIndexOf('/'))||'/');
      let expires=Infinity;
      if(attrs.has('expires')) {const timestamp=Date.parse(attrs.get('expires'));if(Number.isFinite(timestamp))expires=timestamp;}
      if(/^-?\d+$/.test(attrs.get('max-age')??''))expires=Date.now()+Number(attrs.get('max-age'))*1000;
      const key=name+'\n'+path;
      if(!value||expires<=Date.now())this.values.delete(key);
      else this.values.set(key,{name,value,path,expires});
    }
    if(this.values.size>100)fail('cookies_size');
  }
  forURL(url) {
    return [...this.values.values()].filter(c=>c.expires>Date.now()&&(url.pathname===c.path||url.pathname.startsWith(c.path.endsWith('/')?c.path:c.path+'/'))).sort((a,b)=>b.path.length-a.path.length);
  }
}

export async function mintLearningXToken(courseId,env,fetcher=fetch) {
  if(!Number.isSafeInteger(courseId)||courseId<1)fail('course_id');
  if(typeof env.CANVAS_TOKEN!=='string'||!env.CANVAS_TOKEN||/\s/.test(env.CANVAS_TOKEN))fail('canvas_token');
  const signal=AbortSignal.timeout(45000),jar=new SchoolCookies();
  async function request(url,{body,canvas=false}={}) {
    const headers={Accept:canvas?'application/json':'text/html'};
    if(canvas)headers.Authorization=`Bearer ${env.CANVAS_TOKEN}`;
    else {
      const cookies=jar.forURL(url).map(c=>`${c.name}=${c.value}`).join('; ');
      if(cookies)headers.Cookie=cookies;
    }
    if(body!==undefined)headers['Content-Type']='application/x-www-form-urlencoded';
    let response;
    try {response=await fetcher(url.href,{method:body===undefined?'GET':'POST',body,headers,redirect:'manual',credentials:'omit',signal});}
    catch {fail('network');}
    let text;
    try {text=response.body?new TextDecoder().decode(await boundedBytes(response,MAX_BODY)):'';}
    catch {fail('response_size');}
    jar.accept(response.headers,url);
    return {response,text};
  }
  const prefix=`/courses/${courseId}/external_tools/`;
  const endpoint=schoolURL(`/api/v1/courses/${courseId}/external_tools/sessionless_launch?id=3&launch_type=course_navigation`);
  const first=await request(endpoint,{canvas:true});
  if(first.response.status!==200)fail(`launch_api_${first.response.status}`);
  let launch;
  try {launch=parseCanvasJSON(first.text);}catch {fail('launch_json');}
  if(String(launch?.id)!=='3')fail('tool_id');
  let url=schoolURL(launch.url);
  if(!url.pathname.startsWith(prefix))fail('launch_path');
  let body,posted=false;
  const resourcesURL=schoolURL(`/learningx/api/v1/courses/${courseId}/resources_db`);
  for(let step=0;step<8;step++) {
    const {response,text}=await request(url,{body});
    if(response.status>=400)fail(`launch_page_${response.status}`);
    const tokens=new Set(jar.forURL(resourcesURL).filter(c=>c.name==='xn_api_token').map(c=>c.value));
    if(tokens.size===1) {
      const token=[...tokens][0];
      if(!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token))fail('token_format');
      return token;
    }
    if([301,302,303,307,308].includes(response.status)) {
      if(body!==undefined&&[307,308].includes(response.status))fail('post_redirect');
      url=schoolURL(response.headers.get('Location'),url);
      if(!(url.pathname.startsWith(prefix)||url.pathname.startsWith('/learningx/'))||url.pathname.includes('%')||/progress|submit|grade|attendance/i.test(url.pathname))fail('interactive_login');
      body=undefined;continue;
    }
    if(response.status!==200)fail(`launch_page_${response.status}`);
    if(posted)fail('cookie_missing');
    ({url,body}=signedLaunchForm(text,url));posted=true;
  }
  fail('redirect_limit');
}

// JWT expiry is only a cache hint, never a signature/authorization check.
// The school API validates every token. Cache strings only: sharing an active
// network promise between Cloudflare requests would cross request I/O scopes.
function cacheDeadline(token) {
  let expiry=Date.now()+5*60000;
  try {
    const part=token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/');
    const exp=JSON.parse(atob(part.padEnd(Math.ceil(part.length/4)*4,'='))).exp;
    if(typeof exp==='number'&&Number.isFinite(exp))expiry=exp*1000;
  }catch{/* Short cache for tokens without a usable expiry hint. */}
  return Math.min(expiry-60000,Date.now()+3600000);
}

export async function learningXAuth(courseId,env,fetcher=fetch,rejectedToken) {
  if(!env.CANVAS_TOKEN)fail('canvas_token');
  let cache=caches.get(fetcher);if(!cache){cache=new Map();caches.set(fetcher,cache);}
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(env.CANVAS_TOKEN));
  const key=courseId+':'+Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
  const previous=cache.get(key);
  if(previous&&previous.until>Date.now()&&previous.token!==rejectedToken)return previous.token;
  cache.delete(key);
  const token=await mintLearningXToken(courseId,env,fetcher);
  if(cache.size>=32)cache.delete(cache.keys().next().value);
  cache.set(key,{token,until:cacheDeadline(token)});
  return token;
}
