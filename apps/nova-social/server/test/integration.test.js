// اختبار تكاملي كامل: خادم Nova Social مقابل محاكي لـ Meta Graph API
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ADMIN = 'test-admin-token-0123456789abcdef';
const SERVER_PORT = 18787;
const MOCK_PORT = 18788;
const BASE = `http://127.0.0.1:${SERVER_PORT}`;
const calls = [];
let containerChecks = {};
let transientOnce = true;
let mock; let server; let dataDir;

function startMock() {
  mock = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${MOCK_PORT}`);
    let body = '';
    for await (const c of req) body += c;
    const params = Object.fromEntries(new URLSearchParams(req.method === 'GET' ? url.search : body));
    const p = url.pathname.replace(/^\/v\d+\.\d+\//, '');
    calls.push({ method: req.method, path: p, params });
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    // يتحقق المحاكي من أن رابط الوسائط عام ويمكن تحميله — كما يفعل خادم Meta
    const fetchable = async (u) => { const r = await fetch(u); const b = Buffer.from(await r.arrayBuffer()); return r.ok && b.length > 100 ? r.headers.get('content-type') : null; };

    if (req.method !== 'GET' && !params.appsecret_proof && params.access_token) return send(400, { error: { code: 100, message: 'missing proof' } });
    if (p === 'oauth/access_token') {
      if (params.code === 'good-code') return send(200, { access_token: 'SHORT' });
      if (params.fb_exchange_token === 'SHORT') return send(200, { access_token: 'LONG', expires_in: 5184000 });
      return send(400, { error: { code: 100, message: 'bad code' } });
    }
    if (p === 'me') return send(200, { id: 'U1', name: 'Oussama' });
    if (p === 'me/accounts') return send(200, { data: [
      { id: 'P1', name: 'صفحة الدكتور', access_token: 'PAGE1', tasks: ['CREATE_CONTENT', 'MANAGE'],
        picture: { data: { url: 'https://x/p.jpg' } },
        instagram_business_account: { id: 'IG1', username: 'prof_haigoune', name: 'Dr H' } },
      { id: 'P2', name: 'صفحة معطلة', access_token: 'BADTOKEN', tasks: ['CREATE_CONTENT'] },
      { id: 'P3', name: 'صفحة للمشاهدة فقط', access_token: 'X', tasks: ['ANALYZE'] },
    ] });
    if (params.access_token === 'BADTOKEN') return send(400, { error: { code: 190, message: 'Error validating access token' } });

    if (p === 'P1/photos') {
      const ct = await fetchable(params.url);
      if (ct !== 'image/jpeg') return send(400, { error: { code: 100, message: 'bad image ' + ct } });
      if (transientOnce) { transientOnce = false; return send(500, { error: { code: 2, message: 'Service temporarily unavailable', is_transient: true } }); }
      return send(200, { id: 'PH1', post_id: 'P1_POST1' });
    }
    if (p === 'P1/videos') {
      const ct = await fetchable(params.file_url);
      if (ct !== 'video/mp4') return send(400, { error: { code: 100, message: 'bad video ' + ct } });
      return send(200, { id: 'V1' });
    }
    if (p === 'P1_POST1') return send(200, { permalink_url: 'https://facebook.com/P1/posts/1' });
    if (p === 'IG1/media') {
      const u = params.video_url || params.image_url;
      const ct = await fetchable(u);
      if (params.video_url && (params.media_type !== 'REELS' || ct !== 'video/mp4')) return send(400, { error: { code: 100, message: 'bad reel' } });
      if (params.image_url && ct !== 'image/jpeg') return send(400, { error: { code: 9004, message: 'Only JPEG' } });
      const id = `C${Object.keys(containerChecks).length + 1}`;
      containerChecks[id] = 0;
      return send(200, { id });
    }
    if (/^C\d+$/.test(p)) {
      containerChecks[p]++;
      return send(200, { status_code: containerChecks[p] < 2 ? 'IN_PROGRESS' : 'FINISHED', id: p });
    }
    if (p === 'IG1/media_publish') return send(200, { id: `M_${params.creation_id}` });
    if (/^M_C\d+$/.test(p)) return send(200, { permalink: `https://instagram.com/p/${p}` });
    send(404, { error: { code: 803, message: 'unknown path ' + p } });
  });
  return new Promise(r => mock.listen(MOCK_PORT, r));
}

async function api(method, p, body, raw) {
  const res = await fetch(BASE + p, {
    method,
    headers: { authorization: `Bearer ${ADMIN}`, ...(raw ? { 'content-type': 'application/octet-stream' } : body ? { 'content-type': 'application/json' } : {}) },
    body: raw || (body ? JSON.stringify(body) : undefined),
  });
  const j = await res.json().catch(() => null);
  return { status: res.status, body: j };
}

async function upload(file, mimeType) {
  const buf = readFileSync(path.join(here, 'fixtures', file));
  const init = await api('POST', '/api/uploads', { filename: file, mimeType, size: buf.length });
  assert.equal(init.status, 200);
  const half = Math.floor(buf.length / 2);
  let r = await api('PUT', `/api/uploads/${init.body.uploadId}?offset=0`, null, buf.subarray(0, half));
  assert.equal(r.body.received, half);
  r = await api('PUT', `/api/uploads/${init.body.uploadId}?offset=0`, null, buf.subarray(half)); // إزاحة خاطئة
  assert.equal(r.status, 409);
  r = await api('PUT', `/api/uploads/${init.body.uploadId}?offset=${half}`, null, buf.subarray(half));
  assert.equal(r.body.received, buf.length);
  const done = await api('POST', `/api/uploads/${init.body.uploadId}/complete`);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  return done.body;
}

const waitFor = async (fn, ms = 15000) => {
  const t0 = Date.now();
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise(r => setTimeout(r, 200)); }
};

before(async () => {
  await startMock();
  dataDir = mkdtempSync(path.join(tmpdir(), 'nova-'));
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(here, '..', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(SERVER_PORT), DATA_DIR: dataDir, PUBLIC_URL: BASE, ADMIN_TOKEN: ADMIN,
      ENCRYPTION_KEY: 'a'.repeat(64), META_APP_ID: '123', META_APP_SECRET: 'sec', META_CONFIG_ID: '1459805982451805',
      GRAPH_BASE: `http://127.0.0.1:${MOCK_PORT}`, SCHEDULER_INTERVAL_MS: '300', RETRY_BASE_MS: '500', IG_POLL_MS: '300' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', d => process.stderr.write(d));
  await waitFor(async () => (await fetch(BASE + '/health').catch(() => null))?.ok);
});

after(() => { server?.kill(); mock?.close(); rmSync(dataDir, { recursive: true, force: true }); });

test('حماية API بالمفتاح + الصفحات العامة', async () => {
  const r = await fetch(BASE + '/api/status');
  assert.equal(r.status, 401);
  for (const p of ['/privacy', '/data-deletion']) {
    const x = await fetch(BASE + p);
    assert.equal(x.status, 200);
    assert.match(x.headers.get('content-type'), /html/);
  }
});

test('ربط Meta: تبادل الرمز وجلب الصفحات وحساب إنستغرام', async () => {
  const c = await api('POST', '/api/meta/connect');
  const u = new URL(c.body.url);
  assert.equal(u.searchParams.get('client_id'), '123');
  assert.equal(u.searchParams.get('config_id'), '1459805982451805'); // Facebook Login for Business
  assert.equal(u.searchParams.get('scope'), null);
  assert.equal(u.searchParams.get('redirect_uri'), BASE + '/auth/meta/callback');
  const state = u.searchParams.get('state');
  const bad = await fetch(`${BASE}/auth/meta/callback?code=good-code&state=wrong`, { redirect: 'manual' });
  assert.match(bad.headers.get('location'), /error=/);
  const r = await fetch(`${BASE}/auth/meta/callback?code=good-code&state=${state}`, { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /^novasocial:\/\/meta-connected\?ok=1&pages=2&instagram=1/);
  const accts = await api('GET', '/api/accounts');
  assert.deepEqual(accts.body.map(a => a.id).sort(), ['fb:P1', 'fb:P2', 'ig:IG1']);
  // الرموز لا تُحفظ نصًا واضحًا
  const dbRaw = readFileSync(path.join(dataDir, 'nova.db')).toString('latin1');
  assert.ok(!dbRaw.includes('PAGE1') && !dbRaw.includes('LONG'));
  // إعادة استعمال state مرفوضة
  const again = await fetch(`${BASE}/auth/meta/callback?code=good-code&state=${state}`, { redirect: 'manual' });
  assert.match(again.headers.get('location'), /error=/);
});

test('رفع صورة PNG تُحوَّل إلى JPEG، وفيديو بصيغة غريبة يُحوَّل إلى MP4', async () => {
  const img = await upload('photo.png', 'image/png');
  assert.equal(img.kind, 'image');
  assert.match(img.url, /\.jpg$/);
  assert.equal((await fetch(img.url)).headers.get('content-type'), 'image/jpeg');
  const vid = await upload('odd.avi', 'video/x-msvideo');
  assert.equal(vid.kind, 'video');
  assert.match(vid.url, /\.mp4$/);
  assert.ok(vid.thumbnailUrl);
});

test('جدولة صورة على فيسبوك + إنستغرام: خطأ مؤقت ثم نجاح', async () => {
  const img = await upload('photo.png', 'image/png');
  const bad = await api('POST', '/api/posts', { caption: 'x', mediaId: img.id, accountIds: [], publishAt: new Date().toISOString() });
  assert.equal(bad.status, 400);
  const past = await api('POST', '/api/posts', { caption: 'x', mediaId: img.id, accountIds: ['fb:P1'], publishAt: '2020-01-01T00:00:00Z' });
  assert.equal(past.status, 400);
  const at = new Date(Date.now() + 1500).toISOString();
  const r = await api('POST', '/api/posts', { caption: 'درس اليوم #بكالوريا', mediaId: img.id, accountIds: ['fb:P1', 'ig:IG1'], publishAt: at });
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'scheduled');
  const done = await waitFor(async () => { const p = (await api('GET', `/api/posts/${r.body.id}`)).body; return ['published', 'failed', 'partial'].includes(p.status) && p; }, 20000);
  assert.equal(done.status, 'published', JSON.stringify(done.targets));
  const fb = done.targets.find(t => t.platform === 'facebook');
  const ig = done.targets.find(t => t.platform === 'instagram');
  assert.equal(fb.permalink, 'https://facebook.com/P1/posts/1');
  assert.equal(fb.attempts, 2); // فشل مؤقت ثم نجاح
  assert.match(ig.permalink, /instagram\.com\/p\/M_C/);
  const photoCall = calls.find(c => c.path === 'P1/photos');
  assert.equal(photoCall.params.message, 'درس اليوم #بكالوريا');
});

test('ريل: فيديو على فيسبوك وإنستغرام (REELS) مع انتظار المعالجة', async () => {
  const vid = await upload('reel.mp4', 'video/mp4');
  const r = await api('POST', '/api/posts', { caption: 'ريل', mediaId: vid.id, accountIds: ['fb:P1', 'ig:IG1'], publishNow: true });
  const done = await waitFor(async () => { const p = (await api('GET', `/api/posts/${r.body.id}`)).body; return p.status !== 'scheduled' && p.status !== 'publishing' && p; }, 20000);
  assert.equal(done.status, 'published', JSON.stringify(done.targets));
  const reelCall = calls.find(c => c.path === 'IG1/media' && c.params.media_type === 'REELS');
  assert.equal(reelCall.params.share_to_feed, 'true');
});

test('رمز منتهٍ: فشل + الحساب يحتاج إعادة ربط + إعادة المحاولة', async () => {
  const img = await upload('photo.png', 'image/png');
  const r = await api('POST', '/api/posts', { caption: 'y', mediaId: img.id, accountIds: ['fb:P1', 'fb:P2'], publishNow: true });
  const done = await waitFor(async () => { const p = (await api('GET', `/api/posts/${r.body.id}`)).body; return ['published', 'failed', 'partial'].includes(p.status) && p; });
  assert.equal(done.status, 'partial');
  assert.match(done.targets.find(t => t.accountId === 'fb:P2').error, /190/);
  const acc = (await api('GET', '/api/accounts')).body.find(a => a.id === 'fb:P2');
  assert.equal(acc.status, 'needs_reconnect');
  const retry = await api('POST', `/api/posts/${r.body.id}/retry`);
  assert.equal(retry.body.status, 'publishing');
  const again = await waitFor(async () => { const p = (await api('GET', `/api/posts/${r.body.id}`)).body; return p.status !== 'publishing' && p; });
  assert.equal(again.status, 'partial');
  assert.equal(again.targets.find(t => t.accountId === 'fb:P1').status, 'published'); // لم يُعد نشره مرتين
  assert.equal(calls.filter(c => c.path === 'P1/photos' && c.params.message === 'y').length, 1);
});

test('تعديل وحذف منشور مجدول', async () => {
  const img = await upload('photo.png', 'image/png');
  const at = new Date(Date.now() + 3600_000).toISOString();
  const r = await api('POST', '/api/posts', { caption: 'قديم', mediaId: img.id, accountIds: ['fb:P1'], publishAt: at });
  const at2 = new Date(Date.now() + 7200_000).toISOString();
  const e = await api('PATCH', `/api/posts/${r.body.id}`, { caption: 'جديد', accountIds: ['ig:IG1'], publishAt: at2 });
  assert.equal(e.status, 200);
  assert.equal(e.body.caption, 'جديد');
  assert.equal(e.body.publishAt, at2);
  assert.deepEqual(e.body.targets.map(t => t.accountId), ['ig:IG1']);
  const list = await api('GET', '/api/posts?status=scheduled');
  assert.ok(list.body.some(p => p.id === r.body.id));
  const d = await api('DELETE', `/api/posts/${r.body.id}`);
  assert.equal(d.status, 200);
  assert.equal((await api('GET', `/api/posts/${r.body.id}`)).status, 404);
  assert.equal((await fetch(img.url)).status, 404); // حُذف الملف أيضًا
});

test('تسجيل جهاز للإشعارات', async () => {
  const r = await api('POST', '/api/devices', { token: 'ab'.repeat(32), env: 'sandbox' });
  assert.equal(r.status, 200);
  assert.equal(r.body.pushEnabled, false);
});
