import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Miniflare} from 'miniflare';
import {randomBytes} from 'node:crypto';

test('Workers runtime: /dl and /submit routes, big upload allowed only on /submit', async () => {
  const base = 'https://lms-test.example';
  const seen = [];
  const mf = new Miniflare({modules: true, scriptPath: 'dist/worker.js', compatibilityDate: '2026-08-04', compatibilityFlags: ['nodejs_compat'],
    kvNamespaces: ['OAUTH_KV'], bindings: {PUBLIC_URL: base, OWNER_PASSWORD: randomBytes(32).toString('hex'), CANVAS_TOKEN: 't'},
    outboundService: async req => {
      const u = new URL(req.url); seen.push(req.method + ' ' + u.pathname);
      const j = v => new Response(JSON.stringify(v), {headers: {'Content-Type': 'application/json'}});
      if (u.pathname === '/api/v1/courses/1/assignments/2') return j({id: 2, name: '과제', submission_types: ['online_upload'], lock_at: new Date(Date.now() + 864e5).toISOString()});
      if (u.pathname.endsWith('/submissions/self/files')) return j({upload_url: 'https://upload.example/u', upload_params: {}});
      if (u.hostname === 'upload.example') { const got = await req.arrayBuffer(); seen.push('UPLOAD ' + got.byteLength); return new Response(JSON.stringify({id: 88}), {status: 201}); }
      if (u.pathname === '/api/v1/courses/1/assignments/2/submissions') return j({workflow_state: 'submitted'});
      return new Response('no', {status: 404});
    }});
  try {
    const kv = await mf.getKVNamespace('OAUTH_KV');
    const token = 'T'.repeat(32);
    await kv.put(`act:up:${token}`, JSON.stringify({course_id: 1, assignment_id: 2, name: '과제', allowed_extensions: []}));
    let r = await mf.dispatchFetch(`${base}/submit/${token}`);
    assert.equal(r.status, 200); const html = await r.text(); assert.match(html, /과제 파일 제출/);
    assert.match(r.headers.get('Content-Security-Policy'), /form-action 'self'/);
    const f = new FormData(); f.append('files', new File([new Uint8Array(200000)], 'big.pdf')); f.append('confirm', 'yes');
    const encoded = new Request('https://x.invalid/', {method: 'POST', body: f});
    r = await mf.dispatchFetch(`${base}/submit/${token}`, {method: 'POST', body: new Uint8Array(await encoded.arrayBuffer()),
      headers: {Origin: base, 'Content-Type': encoded.headers.get('Content-Type')}});
    assert.equal(r.status, 200, await r.clone().text());
    assert.ok(seen.includes('POST /api/v1/courses/1/assignments/2/submissions'));
    assert.ok(seen.some(x => x.startsWith('UPLOAD ') && Number(x.slice(7)) > 200000), 'whole file reached the upload host');
    r = await mf.dispatchFetch(`${base}/authorize`, {method: 'POST', body: new Uint8Array(200000), headers: {Origin: base}});
    assert.equal(r.status, 413, 'other routes keep the small body limit');
    r = await mf.dispatchFetch(`${base}/dl/${'Z'.repeat(32)}`); assert.equal(r.status, 410);
    r = await mf.dispatchFetch(base + '/'); assert.match(await r.text(), /1\.6\.0/);
  } finally { await mf.dispose(); }
});
