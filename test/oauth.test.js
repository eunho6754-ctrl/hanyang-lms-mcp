import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Miniflare} from 'miniflare';
import {randomBytes, createHash} from 'node:crypto';

test('Real Workers runtime: private MCP, OAuth consent, PKCE, token refresh, read-only discovery', async () => {
  const base = 'https://lms-test.example';
  const password = randomBytes(32).toString('hex');
  const mf = new Miniflare({modules: true, scriptPath: 'dist/worker.js',
    outboundService: async () => new Response(null,{status:401}),
    compatibilityDate: '2026-08-04', compatibilityFlags: ['nodejs_compat'],
    kvNamespaces: ['OAUTH_KV'], bindings: {PUBLIC_URL: base, OWNER_PASSWORD: password, CANVAS_TOKEN: 'synthetic-school-token'}});
  const send = (path, init) => mf.dispatchFetch(base + path, init);
  const formPost = (path, params, headers = {}) => send(path, {method: 'POST', body: new URLSearchParams(params), headers, redirect: 'manual'});
  try {
    for (const [path,code] of [
      ['/authorize','AUTH_CLIENT_MISSING'],
      ['/authorize?client_id=unregistered-sensitive-value&state=private-state','AUTH_CLIENT_UNKNOWN'],
      ['/authorize?client_id=https%3A%2F%2Fchatgpt.com%2Foauth%2Fclient.json','AUTH_DCR_REQUIRED'],
    ]) {
      const diagnostic = await send(path);
      assert.equal(diagnostic.status,400);
      const body = await diagnostic.text();
      assert.ok(body.includes(code));
      assert.ok(!body.includes('unregistered-sensitive-value') && !body.includes('private-state'));
    }
    let r = await send('/mcp'); assert.equal(r.status, 401);
    assert.ok(r.headers.get('WWW-Authenticate').includes('resource_metadata'));
    r = await send('/.well-known/oauth-authorization-server');
    const discovery = await r.json();
    assert.deepEqual(discovery.code_challenge_methods_supported, ['S256']);
    assert.ok(!discovery.client_id_metadata_document_supported);
    const registrationPath = new URL(discovery.registration_endpoint).pathname;
    r = await send(registrationPath, {method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({client_name:'Evil',redirect_uris:['https://evil.invalid/callback']})});
    assert.equal(r.status, 400);
    r = await send(registrationPath, {method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({client_name:'Claude',redirect_uris:['https://claude.ai/api/mcp/auth_callback'],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']})});
    assert.equal(r.status, 201, 'Claude callback must be registrable');
    const redirectUri = 'https://chatgpt.com/connector_platform/oauth/callback';
    r = await send(registrationPath, {method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({client_name:'ChatGPT test',redirect_uris:[redirectUri],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']})});
    assert.equal(r.status, 201, await r.clone().text());
    const client = await r.json();
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const authorization = '/authorize?' + new URLSearchParams({client_id:client.client_id,redirect_uri:redirectUri,response_type:'code',scope:'lms:read offline_access',state:'test-state',code_challenge:challenge,code_challenge_method:'S256',resource:base+'/mcp'});
    for (const [key,value,code] of [
      ['redirect_uri','https://chatgpt.com/wrong','AUTH_REDIRECT_MISMATCH'],
      ['resource',base+'/wrong','AUTH_RESOURCE_MISMATCH'],
      ['code_challenge_method','plain','AUTH_PKCE_METHOD'],
    ]) {
      const invalid = new URL(base+authorization);invalid.searchParams.set(key,value);
      const response=await send(invalid.pathname+invalid.search);
      assert.equal(response.status,400);assert.ok((await response.text()).includes(code));
    }
    r = await send(authorization);
    assert.equal(r.status, 200, await r.clone().text());
    assert.equal(r.headers.get('Referrer-Policy'), 'same-origin');
    const page = await r.text();
    const handle = page.match(/name="handle" value="([^"]+)"/)[1];
    const cookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    let bad = await formPost('/authorize', {handle,password,decision:'approve'}, {Origin: 'https://evil.invalid',Cookie:cookie});
    assert.equal(bad.status, 403);
    bad = await formPost('/authorize', {handle,password,decision:'approve'}, {Origin:'null',Cookie:cookie});
    assert.equal(bad.status, 403);
    bad = await formPost('/authorize', {handle,password:'incorrect',decision:'approve'}, {Origin:base,Cookie:cookie});
    assert.equal(bad.status, 401);
    bad = await formPost('/authorize', {handle,password,decision:'approve'}, {Origin:base});
    assert.equal(bad.status, 400);
    r = await formPost('/authorize', {handle,password,decision:'approve'}, {Origin:base,Cookie:cookie});
    assert.equal(r.status, 302, await r.clone().text());
    const redirected = new URL(r.headers.get('Location'));
    assert.equal(redirected.searchParams.get('state'), 'test-state');
    const code = redirected.searchParams.get('code');
    const tokenPath = new URL(discovery.token_endpoint).pathname;
    const tokenParams = {grant_type:'authorization_code',code,client_id:client.client_id,redirect_uri:redirectUri,code_verifier:verifier,resource:base+'/mcp'};
    bad = await formPost(tokenPath, {...tokenParams,code_verifier:randomBytes(32).toString('base64url')});
    assert.equal(bad.status, 400);
    r = await formPost(tokenPath, tokenParams);
    assert.equal(r.status, 200, await r.clone().text());
    const tokens = await r.json();
    assert.ok(tokens.access_token); assert.ok(tokens.refresh_token);
    const rpc = async (method, params, token = tokens.access_token) => {
      return send('/mcp', {method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2025-03-26'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
    };
    r = await rpc('initialize', {protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'test',version:'1'}});
    assert.equal(r.status,200,await r.clone().text());
    assert.ok((await r.json()).result.serverInfo);
    r = await rpc('tools/list', {});
    assert.equal(r.status,200,await r.clone().text());
    const listed = (await r.json()).result.tools;
    assert.equal(listed.length,33);
    for (const name of ['list_learningx_resources','read_learningx_file','read_learningx_file_images']) {
      assert.ok(listed.some(tool=>tool.name===name));
    }
    const invalidCanvasToken=await rpc('tools/call',{name:'list_learningx_resources',arguments:{course_id:100001}});
    const diagnostic=await invalidCanvasToken.json();
    assert.equal(diagnostic.result.isError,true);
    assert.match(diagnostic.result.content[0].text,/launch_api_401/);
    const writers=['check_course_changes','get_download_link','prepare_submission','confirm_submission'];
    assert.ok(listed.filter(t=>!writers.includes(t.name)).every(t => t.annotations.readOnlyHint && !t.annotations.destructiveHint));
    assert.equal(listed.find(t=>t.name === 'confirm_submission').annotations.destructiveHint,true);
    assert.equal(listed.find(t=>t.name === 'check_course_changes').annotations.readOnlyHint,false);
    assert.equal(listed.find(t=>t.name === 'check_course_changes').annotations.destructiveHint,false);
    assert.ok(!JSON.stringify(listed).includes('synthetic-school-token'));
    r = await rpc('tools/call', {name:'list_assignments',arguments:{course_id:-1}});
    const invalid = await r.json();
    assert.ok(invalid.error || invalid.result?.isError);
    bad = await rpc('tools/list', {}, 'made-up-token'); assert.equal(bad.status,401);
    r = await formPost(tokenPath, {grant_type:'refresh_token',refresh_token:tokens.refresh_token,client_id:client.client_id,resource:base+'/mcp'});
    assert.equal(r.status,200,await r.clone().text());
    const refreshed = await r.json(); assert.ok(refreshed.access_token);
    r = await rpc('tools/list', {}, refreshed.access_token); assert.equal(r.status,200);
    // Replay detection intentionally invalidates the grant, so test it last.
    bad = await formPost(tokenPath, tokenParams); assert.equal(bad.status, 400);
  } finally { await mf.dispose(); }
});
