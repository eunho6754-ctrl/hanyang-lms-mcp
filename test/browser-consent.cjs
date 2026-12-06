// Run: node test/browser-consent.cjs (requires Playwright + Chromium).
// Optional CHROMIUM_BUNDLE_MODULE points to installed @sparticuz/chromium.
const {chromium} = require('playwright');
const {Miniflare} = require('miniflare');
const {randomBytes, createHash} = require('node:crypto');
const assert = require('node:assert/strict');
(async () => {
  const base='https://lms-test.example', password=randomBytes(32).toString('hex');
  const mf=new Miniflare({modules:true,scriptPath:'dist/worker.js',compatibilityDate:'2026-08-04',compatibilityFlags:['nodejs_compat'],kvNamespaces:['OAUTH_KV'],bindings:{PUBLIC_URL:base,OWNER_PASSWORD:password,CANVAS_TOKEN:'synthetic'}});
  let browser;
  try {
    let launch={headless:true};
    if(process.env.CHROMIUM_BUNDLE_MODULE) {
      const imported=require(process.env.CHROMIUM_BUNDLE_MODULE), bundled=imported.default||imported;
      // Keep normal web security/CSP enabled; bundle defaults disable it.
      launch={...launch,executablePath:await bundled.executablePath(),args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']};
    }
    browser=await chromium.launch(launch);
    console.log('Browser:',browser.version());
    const redirectUri='https://chatgpt.com/connector/oauth/browser-test';
    const registered=await mf.dispatchFetch(base+'/oauth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({client_name:'Browser test',redirect_uris:[redirectUri],token_endpoint_auth_method:'none',grant_types:['authorization_code'],response_types:['code']})});
    assert.equal(registered.status,201);
    const client=await registered.json();
    for(const mode of ['old-referrer','old-csp','fixed']) {
      const context=await browser.newContext(), submissions=[], violations=[];
      let callbackCount=0;
      const page=await context.newPage();
      const cdp=await context.newCDPSession(page);
      await cdp.send('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}]});
      cdp.on('Fetch.requestPaused',async ({requestId,request:req})=>{
        try {
          if(req.url.startsWith(redirectUri)) {
            callbackCount++;
            return await cdp.send('Fetch.fulfillRequest',{requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'text/html'}],body:Buffer.from('Callback received').toString('base64')});
          }
          assert.equal(new URL(req.url).origin,base);
          const headers=req.headers;
          const r=await mf.dispatchFetch(req.url,{method:req.method,headers,body:req.postData||undefined,redirect:'manual'});
          if(req.method==='POST')submissions.push({origin:headers.Origin||headers.origin,status:r.status,cookiePresent:!!(headers.Cookie||headers.cookie)});
          const responseHeaders=Object.fromEntries(r.headers);
          if(mode==='old-referrer')responseHeaders['referrer-policy']='no-referrer';
          if(mode==='old-csp')responseHeaders['content-security-policy']="default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
          await cdp.send('Fetch.fulfillRequest',{requestId,responseCode:r.status,responseHeaders:Object.entries(responseHeaders).map(([name,value])=>({name,value})),body:Buffer.from(await r.arrayBuffer()).toString('base64')});
        } catch(error) {
          console.error('Intercept failed:',error.message);
          await cdp.send('Fetch.failRequest',{requestId,errorReason:'Failed'}).catch(()=>{});
        }
      });
      const verifier=randomBytes(32).toString('base64url');
      const query=new URLSearchParams({client_id:client.client_id,redirect_uri:redirectUri,response_type:'code',scope:'lms:read offline_access',state:'browser-state',code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',resource:base+'/mcp'});
      page.on('requestfailed',request=>console.log('Request failed:',mode,new URL(request.url()).origin,request.failure()?.errorText));
      page.on('console',msg=>{if(msg.type()==='error'&&/form-action/.test(msg.text()))violations.push('form-action');});
      await page.goto(base+'/authorize?'+query);
      assert.equal((await context.cookies(base)).filter(c=>c.name.startsWith('__Host-oauth-consent-')).length,1);
      await page.locator('input[name=password]').fill(password);
      await page.getByRole('button',{name:'연결 허용'}).click();
      if(mode==='old-referrer') {
        await page.waitForURL(base+'/authorize');
        assert.equal(submissions[0].origin,'null');assert.equal(submissions[0].status,403);
        assert.match(await page.textContent('body'),/Invalid origin/);
        console.log('PASS: old referrer policy reproduces Origin=null and 403');
      } else if(mode==='old-csp') {
        await new Promise(resolve=>setTimeout(resolve,300));
        assert.equal(submissions[0].status,302);assert.equal(submissions[0].cookiePresent,true);
        assert.equal(callbackCount,0);assert.ok(violations.length>0,'CSP rejection must be visible');
        assert.equal((await context.cookies(base)).filter(c=>c.name.startsWith('__Host-oauth-consent-')).length,0);
        await page.getByRole('button',{name:'연결 허용'}).click();
        await page.waitForURL(base+'/authorize');
        assert.equal(submissions[1].status,400);assert.equal(submissions[1].cookiePresent,false);
        assert.match(await page.textContent('body'),/AUTH_COOKIE_MISSING/);
        console.log('PASS: old CSP blocks callback after cookie deletion; retry reproduces AUTH_COOKIE_MISSING');
      } else {
        await page.waitForURL(redirectUri+'**').catch(error=>{console.log('Callback diagnostics:',JSON.stringify({submissions,callbackCount,violations,currentOrigin:new URL(page.url()).origin}));throw error;});
        assert.equal(submissions[0].origin,base);assert.equal(submissions[0].status,302);
        assert.equal(callbackCount,1);assert.equal(violations.length,0);
        assert.equal((await context.cookies(base)).filter(c=>c.name.startsWith('__Host-oauth-consent-')).length,0);
        const callback=new URL(page.url());
        assert.equal(callback.searchParams.get('state'),'browser-state');assert.ok(callback.searchParams.get('code'));
        const token=await mf.dispatchFetch(base+'/oauth/token',{method:'POST',body:new URLSearchParams({grant_type:'authorization_code',code:callback.searchParams.get('code'),client_id:client.client_id,redirect_uri:redirectUri,code_verifier:verifier,resource:base+'/mcp'})});
        assert.equal(token.status,200);assert.ok((await token.json()).access_token);
        console.log('PASS: fixed CSP permits ChatGPT callback and PKCE token exchange');
      }
      await context.close();
    }
  } finally {await browser?.close();await mf.dispose();}
})().catch(error=>{console.error(error);process.exitCode=1;});
