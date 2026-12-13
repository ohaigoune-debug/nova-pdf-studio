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
const MCP_PASS = 'mcp-pass-0123456789-abcdef';
const SERVER_PORT = 18787;
const MOCK_PORT = 18788;
const BASE = `http://127.0.0.1:${SERVER_PORT}`;
const calls = [];
let containerChecks = {};
let transientOnce = true;
let ruploaded = false;
let mock; let server; let dataDir;

function startMock() {
  mock = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${MOCK_PORT}`);
    let body = '';
    for await (const c of req) body += c;
    const params = Object.fromEntries(new URLSearchParams(req.method === 'GET' ? url.search : body));
    const p = url.pathname.replace(/^\/(v\d+\.\d+\/)?/, '');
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
    if (p === 'P1/photo_stories') return params.photo_id ? send(200, { success: true, post_id: 'P1_STORY_PH' }) : send(400, { error: { code: 100, message: 'photo_id' } });
    if (p === 'P1/video_stories') {
      if (params.upload_phase === 'start') return send(200, { video_id: 'VS1', upload_url: `http://127.0.0.1:${MOCK_PORT}/rupload/VS1` });
      if (params.upload_phase === 'finish' && params.video_id === 'VS1' && ruploaded) return send(200, { success: true, post_id: 'P1_STORY_V' });
      return send(400, { error: { code: 100, message: 'bad video story phase' } });
    }
    if (p === 'rupload/VS1') {
      if (req.headers.authorization !== 'OAuth PAGE1') return send(401, { error: { code: 190, message: 'no oauth' } });
      const ct = await fetchable(req.headers.file_url);
      if (ct !== 'video/mp4') return send(400, { error: { code: 100, message: 'bad story video' } });
      ruploaded = true;
      return send(200, { success: true });
    }
    // محاكاة تنزيل Google Drive
    if (p === 'download') {
      const id = url.searchParams.get('id');
      if (id === 'PRIVATE_FILE_ID_1234567890') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<html>sign in</html>'); }
      if (id === 'REDIRECT_FILE_ID_123456789') { res.writeHead(302, { location: `http://127.0.0.1:${MOCK_PORT}/download?id=REEL_FILE_ID_12345678901&export=download` }); return res.end(); }
      const file = id === 'REEL_FILE_ID_12345678901' ? 'reel.mp4' : id === 'PHOTO_FILE_ID_1234567890' ? 'photo.png' : null;
      if (!file) return send(404, {});
      const buf = readFileSync(path.join(here, 'fixtures', file));
      res.writeHead(200, { 'content-type': file.endsWith('mp4') ? 'video/mp4' : 'image/png', 'content-length': buf.length,
        'content-disposition': `attachment; filename="${file}"` });
      return res.end(buf);
    }
    if (p === 'EVIL') return send(200, { secret: true });
    if (p === 'embeddedfolderview') {
      const id = url.searchParams.get('id');
      if (id !== 'FOLDER_ID_1234567890ab') { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(`<html><div class="flip-entries">
        <div class="flip-entry" id="entry-PHOTO_FILE_ID_1234567890"><a href="https://drive.google.com/file/d/PHOTO_FILE_ID_1234567890/view"><div class="flip-entry-title">S1_fri_story.png</div></a></div>
        <div class="flip-entry" id="entry-REEL_FILE_ID_12345678901"><a href="https://drive.google.com/file/d/REEL_FILE_ID_12345678901/view"><div class="flip-entry-title">P5_tue_post.mp4</div></a></div>
        <div class="flip-entry" id="entry-NOTES_FILE_ID_1234567890"><a href="https://docs.google.com/document/d/NOTES_FILE_ID_1234567890/edit"><div class="flip-entry-title">طلبات التصميم</div></a></div>
      </div></html>`);
    }
    if (p === 'P1/feed') {
      const att = JSON.parse(params.attached_media || '[]');
      if (att.length < 2 || att.some(a => !a.media_fbid)) return send(400, { error: { code: 100, message: 'attached_media' } });
      return send(200, { id: 'P1_ALBUM1' });
    }
    if (p === 'P1_ALBUM1') return send(200, { permalink_url: 'https://facebook.com/P1/posts/album1' });
    if (p === 'IG1/media' && params.media_type === 'CAROUSEL') {
      const kids = String(params.children || '').split(',').filter(Boolean);
      if (kids.length < 2 || kids.some(k => !(k in containerChecks))) return send(400, { error: { code: 100, message: 'bad children' } });
      const id = `C${Object.keys(containerChecks).length + 1}`;
      containerChecks[id] = 0;
      return send(200, { id });
    }
    if (p === 'IG1/media') {
      const u = params.video_url || params.image_url;
      const ct = await fetchable(u);
      if (params.media_type === 'STORIES' && params.caption) return send(400, { error: { code: 100, message: 'stories have no caption' } });
      if (params.video_url && (!['REELS', 'STORIES'].includes(params.media_type) || ct !== 'video/mp4')) return send(400, { error: { code: 100, message: 'bad reel' } });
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
      GRAPH_BASE: `http://127.0.0.1:${MOCK_PORT}`, SCHEDULER_INTERVAL_MS: '300', RETRY_BASE_MS: '500', IG_POLL_MS: '300',
      MCP_PASSWORD: MCP_PASS, MEDIA_FETCH_HOSTS: '127.0.0.1', DRIVE_DOWNLOAD_BASE: `http://127.0.0.1:${MOCK_PORT}`, DRIVE_FOLDER_BASE: `http://127.0.0.1:${MOCK_PORT}` },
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

test('ستوري: صورة وفيديو على صفحة فيسبوك وإنستغرام (بلا وصف)', async () => {
  const img = await upload('photo.png', 'image/png');
  const r1 = await api('POST', '/api/posts', { caption: 'لا يظهر', mediaId: img.id, accountIds: ['fb:P1', 'ig:IG1'], format: 'story', publishNow: true });
  assert.equal(r1.status, 201);
  assert.equal(r1.body.format, 'story');
  const vid = await upload('reel.mp4', 'video/mp4');
  const r2 = await api('POST', '/api/posts', { mediaId: vid.id, accountIds: ['fb:P1', 'ig:IG1'], format: 'story', publishNow: true });
  for (const id of [r1.body.id, r2.body.id]) {
    const done = await waitFor(async () => { const p = (await api('GET', `/api/posts/${id}`)).body; return ['published', 'failed', 'partial'].includes(p.status) && p; }, 20000);
    assert.equal(done.status, 'published', JSON.stringify(done.targets));
  }
  assert.ok(calls.some(c => c.path === 'P1/photos' && c.params.published === 'false'));
  assert.ok(calls.some(c => c.path === 'P1/photo_stories'));
  assert.ok(calls.some(c => c.path === 'P1/video_stories' && c.params.upload_phase === 'finish'));
  assert.equal(calls.filter(c => c.path === 'IG1/media' && c.params.media_type === 'STORIES').length, 2);
  const bad = await api('POST', '/api/posts', { mediaId: img.id, accountIds: ['fb:P1'], format: 'carousel', publishNow: true });
  assert.equal(bad.status, 400);
});

test('كاروسيل: 3 صور ألبومًا في إنستغرام ومنشورًا متعدد الصور في فيسبوك', async () => {
  const a = await upload('photo.png', 'image/png');
  const b = await upload('photo.png', 'image/png');
  const c = await upload('photo.png', 'image/png');
  const vid = await upload('reel.mp4', 'video/mp4');
  const one = await api('POST', '/api/posts', { caption: 'x', mediaIds: [a.id], accountIds: ['fb:P1'], publishNow: true });
  assert.equal(one.status, 400);
  const withVideo = await api('POST', '/api/posts', { caption: 'x', mediaIds: [a.id, vid.id], accountIds: ['fb:P1'], publishNow: true });
  assert.equal(withVideo.status, 400);
  const story = await api('POST', '/api/posts', { mediaIds: [a.id, b.id], accountIds: ['fb:P1'], format: 'story', publishNow: true });
  assert.equal(story.status, 400);
  const before = calls.length;
  const r = await api('POST', '/api/posts', { caption: 'ملخّص الدرس في 3 صور', mediaIds: [a.id, b.id, c.id], accountIds: ['fb:P1', 'ig:IG1'], publishNow: true });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.items.map(i => i.id), [a.id, b.id, c.id]);
  const done = await waitFor(async () => { const p = (await api('GET', `/api/posts/${r.body.id}`)).body; return ['published', 'failed', 'partial'].includes(p.status) && p; }, 20000);
  assert.equal(done.status, 'published', JSON.stringify(done.targets));
  const mine = calls.slice(before);
  assert.equal(mine.filter(x => x.path === 'IG1/media' && x.params.is_carousel_item === 'true').length, 3);
  const parent = mine.find(x => x.path === 'IG1/media' && x.params.media_type === 'CAROUSEL');
  assert.equal(parent.params.caption, 'ملخّص الدرس في 3 صور');
  assert.equal(parent.params.children.split(',').length, 3);
  const feed = mine.find(x => x.path === 'P1/feed');
  assert.equal(JSON.parse(feed.params.attached_media).length, 3);
  assert.equal(done.targets.find(t => t.platform === 'facebook').permalink, 'https://facebook.com/P1/posts/album1');
  // تعديل: كاروسيل جديد ثم الرجوع إلى صورة واحدة
  const at = new Date(Date.now() + 3600_000).toISOString();
  const s = await api('POST', '/api/posts', { caption: 'لاحقًا', mediaIds: [b.id, c.id], accountIds: ['ig:IG1'], publishAt: at });
  const single = await api('PATCH', `/api/posts/${s.body.id}`, { mediaId: a.id });
  assert.equal(single.body.items.length, 0);
  const again = await api('PATCH', `/api/posts/${s.body.id}`, { mediaIds: [c.id, b.id] });
  assert.deepEqual(again.body.items.map(i => i.id), [c.id, b.id]);
  // حذفه لا يحذف صورًا يستعملها المنشور المنشور سابقًا قبل انتهاء الاحتفاظ؟ نحذف فقط غير المستعملة
  await api('DELETE', `/api/posts/${s.body.id}`);
  assert.equal((await fetch(b.url)).status, 200);
});

// ———————— موصل Claude (MCP + OAuth) ————————
const CB = 'https://claude.ai/api/mcp/auth_callback';
let mcpToken = null; let refreshToken = null;
const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function rpc(method, params, token = mcpToken) {
  const res = await fetch(BASE + '/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
}
const call = async (name, args = {}) => {
  const r = await rpc('tools/call', { name, arguments: args });
  assert.equal(r.status, 200);
  return { isError: !!r.body.result.isError, data: r.body.result.structuredContent, text: r.body.result.content[0].text };
};

test('MCP: بدون رمز → 401 مع رابط اكتشاف OAuth', async () => {
  const r = await rpc('initialize', {}, null);
  assert.equal(r.status, 401);
  assert.match(r.headers.get('www-authenticate'), /resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource"/);
  const prm = await (await fetch(BASE + '/.well-known/oauth-protected-resource')).json();
  assert.equal(prm.resource, BASE + '/mcp');
  const as = await (await fetch(BASE + '/.well-known/oauth-authorization-server')).json();
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
  const fake = await rpc('initialize', {}, 'nsa_fake');
  assert.equal(fake.status, 401);
});

test('OAuth: تسجيل العميل وكلمة السر وPKCE وتبادل الرمز وتجديده', async () => {
  const evil = await fetch(BASE + '/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://evil.example/cb'] }) });
  assert.equal(evil.status, 400);
  const reg = await (await fetch(BASE + '/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [CB], client_name: 'Claude' }) })).json();
  assert.match(reg.client_id, /^nsc_/);
  const verifier = b64url(Buffer.from('v'.repeat(48)));
  const { createHash } = await import('node:crypto');
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const q = { response_type: 'code', client_id: reg.client_id, redirect_uri: CB, code_challenge: challenge, code_challenge_method: 'S256', state: 'st8' };
  const page = await fetch(`${BASE}/oauth/authorize?${new URLSearchParams(q)}`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /كلمة سر الموصل/);
  const badUri = await fetch(`${BASE}/oauth/authorize?${new URLSearchParams({ ...q, redirect_uri: 'https://evil.example/cb' })}`);
  assert.equal(badUri.status, 400);
  const wrong = await fetch(`${BASE}/oauth/authorize`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ ...q, password: 'wrong-password-xx' }) });
  assert.equal(wrong.status, 401);
  const ok = await fetch(`${BASE}/oauth/authorize`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ ...q, password: MCP_PASS }) });
  assert.equal(ok.status, 302);
  const loc = new URL(ok.headers.get('location'));
  assert.equal(loc.origin + loc.pathname, CB);
  assert.equal(loc.searchParams.get('state'), 'st8');
  const code = loc.searchParams.get('code');
  const badPkce = await fetch(`${BASE}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: b64url(Buffer.from('x'.repeat(48))), client_id: reg.client_id, redirect_uri: CB }) });
  assert.equal(badPkce.status, 400);
  // الرمز استُهلك بالمحاولة الفاشلة — نحصل على رمز جديد
  const ok2 = await fetch(`${BASE}/oauth/authorize`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ ...q, password: MCP_PASS }) });
  const code2 = new URL(ok2.headers.get('location')).searchParams.get('code');
  const tok = await (await fetch(`${BASE}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code: code2, code_verifier: verifier, client_id: reg.client_id, redirect_uri: CB }) })).json();
  assert.match(tok.access_token, /^nsa_/);
  assert.equal(tok.token_type, 'Bearer');
  const reuse = await fetch(`${BASE}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code: code2, code_verifier: verifier }) });
  assert.equal(reuse.status, 400);
  const ref = await (await fetch(`${BASE}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tok.refresh_token }) })).json();
  assert.match(ref.access_token, /^nsa_/);
  const oldRefresh = await fetch(`${BASE}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tok.refresh_token }) });
  assert.equal(oldRefresh.status, 400); // تدوير
  mcpToken = ref.access_token; refreshToken = ref.refresh_token;
  // رمز الـ API الخاص بالتطبيق لا يفتح MCP، ورمز MCP لا يفتح API
  assert.equal((await rpc('ping', {}, ADMIN)).status, 401);
  assert.equal((await fetch(BASE + '/api/status', { headers: { authorization: `Bearer ${mcpToken}` } })).status, 401);
});

test('MCP: initialize و tools/list', async () => {
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(init.body.result.protocolVersion, '2025-06-18');
  assert.ok(init.body.result.capabilities.tools);
  const n = await fetch(BASE + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${mcpToken}` }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  assert.equal(n.status, 202);
  const list = await rpc('tools/list', {});
  const names = list.body.result.tools.map(t => t.name);
  for (const t of ['get_status', 'list_accounts', 'add_media_from_drive', 'schedule_posts', 'list_posts', 'update_post', 'cancel_post']) assert.ok(names.includes(t), t);
  assert.equal((await rpc('nope', {})).body.error.code, -32601);
});

test('MCP: من Drive إلى منشورات مجدولة (ريل + ستوري) ثم تعديل وإلغاء', async () => {
  const accts = await call('list_accounts');
  assert.ok(accts.data.accounts.some(a => a.account_id === 'ig:IG1'));
  const priv = await call('add_media_from_drive', { url: 'https://drive.google.com/file/d/PRIVATE_FILE_ID_1234567890/view?usp=sharing' });
  assert.ok(priv.isError);
  assert.match(priv.text, /أي شخص لديه الرابط/);
  const folder = await call('add_media_from_drive', { url: 'https://drive.google.com/drive/folders/ABCDEFGHIJKLMNOPQRSTUV' });
  assert.ok(folder.isError);
  const ssrf = await call('add_media_from_drive', { url: `http://127.0.0.2:${MOCK_PORT}/EVIL` });
  assert.ok(ssrf.isError);
  const vid = await call('add_media_from_drive', { url: 'https://drive.google.com/file/d/REDIRECT_FILE_ID_123456789/view' });
  assert.equal(vid.isError, false, vid.text);
  assert.equal(vid.data.status, 'ready');
  assert.equal(vid.data.media.kind, 'video');
  const img = await call('add_media_from_drive', { url: 'https://drive.google.com/open?id=PHOTO_FILE_ID_1234567890' });
  assert.equal(img.data.media.kind, 'image');

  const t1 = new Date(Date.now() + 2 * 86400_000).toISOString();
  const res = await call('schedule_posts', { posts: [
    { media_id: vid.data.media.media_id, account_ids: ['ig:IG1', 'fb:P1'], caption: 'ريل الدرس #بكالوريا', publish_at: t1 },
    { media_id: vid.data.media.media_id, account_ids: ['ig:IG1'], format: 'story', publish_at: t1 },
    { media_id: img.data.media.media_id, account_ids: ['ig:NOPE'], publish_at: t1 },
    { media_id: img.data.media.media_id, account_ids: ['fb:P1'], publish_at: '2020-01-01T10:00:00+01:00' },
  ] });
  assert.equal(res.data.scheduled, 2);
  assert.equal(res.data.failed, 2);
  assert.match(res.data.results[0].publish_at, /\+01:00$/);
  const reelId = res.data.results[0].post_id; const storyId = res.data.results[1].post_id;

  const listed = await call('list_posts', { status: 'scheduled', format: 'story' });
  assert.ok(listed.data.posts.some(p => p.post_id === storyId && p.format === 'story'));
  // التطبيق يرى منشورات Claude أيضًا
  const appView = await api('GET', `/api/posts/${reelId}`);
  assert.equal(appView.body.source, 'claude');

  const t2 = new Date(Date.now() + 3 * 86400_000).toISOString();
  const upd = await call('update_post', { post_id: reelId, caption: 'نص معدّل', publish_at: t2 });
  assert.equal(upd.isError, false, upd.text);
  assert.equal(upd.data.post.caption, 'نص معدّل');
  const c = await call('cancel_post', { post_id: storyId });
  assert.equal(c.data.ok, true);
  assert.equal((await api('GET', `/api/posts/${storyId}`)).status, 404);
  // الوسيط ما زال مستعملًا في الريل فلا يُحذف
  assert.equal((await api('GET', `/api/media/${vid.data.media.media_id}`)).status, 200);

  const st = await call('get_status');
  assert.match(st.data.server_time_algiers, /\+01:00$/);
  assert.ok(st.data.posts_by_status.scheduled >= 1);
});


// ———————— صندوق التصاميم ————————
async function oauthToken(redirect) {
  const { createHash } = await import('node:crypto');
  const reg = await (await fetch(BASE + '/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [redirect] }) })).json();
  const verifier = b64url(Buffer.from('w'.repeat(48)));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const q = { response_type: 'code', client_id: reg.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256' };
  const ok = await fetch(`${BASE}/oauth/authorize`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ ...q, password: MCP_PASS }) });
  const code = new URL(ok.headers.get('location')).searchParams.get('code');
  return (await (await fetch(`${BASE}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier }) })).json()).access_token;
}

test('التصاميم: ChatGPT رسّام فقط يرفع صورة، وClaude يراها ويعتمدها ثم يجدولها', async () => {
  const gpt = await oauthToken('https://chatgpt.com/connector_platform_oauth_redirect');
  const gList = await rpc('tools/list', {}, gpt);
  const gNames = gList.body.result.tools.map(t => t.name);
  assert.ok(gNames.includes('submit_design'));
  assert.ok(!gNames.includes('schedule_posts') && !gNames.includes('review_design'));
  const blocked = await rpc('tools/call', { name: 'schedule_posts', arguments: { posts: [] } }, gpt);
  assert.equal(blocked.body.error.code, -32602);

  const png = readFileSync(path.join(here, 'fixtures', 'photo.png')).toString('base64');
  const sub = await rpc('tools/call', { name: 'submit_design', arguments: { name: 'S2_sat_story', image_base64: `data:image/png;base64,${png}`, note: 'صح أم خطأ' } }, gpt);
  const sd = sub.body.result.structuredContent;
  assert.equal(sd.ok, true, JSON.stringify(sub.body));
  const bad = await rpc('tools/call', { name: 'submit_design', arguments: { name: 'x', image_base64: Buffer.from('hello world, not an image'.repeat(20)).toString('base64') } }, gpt);
  assert.equal(bad.body.result.isError, true);

  const list = await call('list_designs', { status: 'pending' });
  assert.ok(list.data.designs.some(d => d.design_id === sd.design_id && d.name === 'S2_sat_story'));
  const view = await rpc('tools/call', { name: 'view_design', arguments: { design_id: sd.design_id } });
  const img = view.body.result.content.find(c => c.type === 'image');
  assert.equal(img.mimeType, 'image/jpeg');
  assert.ok(Buffer.from(img.data, 'base64').length > 500);

  const notYet = await call('schedule_posts', { posts: [{ design_id: sd.design_id, account_ids: ['ig:IG1'], format: 'story', publish_at: new Date(Date.now() + 86400_000).toISOString() }] });
  assert.equal(notYet.data.failed, 1);
  assert.match(notYet.data.results[0].error, /لم يُعتمد/);
  const rej = await call('review_design', { design_id: sd.design_id, status: 'rejected', note: 'الملامح لا تشبه الأستاذ' });
  assert.equal(rej.data.status, 'rejected');
  await call('review_design', { design_id: sd.design_id, status: 'approved' });
  const sch = await call('schedule_posts', { posts: [{ design_id: sd.design_id, account_ids: ['ig:IG1'], format: 'story', publish_at: new Date(Date.now() + 86400_000).toISOString() }] });
  assert.equal(sch.data.scheduled, 1, JSON.stringify(sch.data));
  const used = (await api('GET', '/api/designs?status=used')).body;
  assert.ok(used.some(d => d.id === sd.design_id));
});

test('التصاميم: استيراد مجلد Drive عام مرة واحدة دون تكرار', async () => {
  const r1 = await call('import_drive_folder', { folder_url: 'https://drive.google.com/drive/folders/FOLDER_ID_1234567890ab?usp=sharing' });
  assert.equal(r1.isError, false, r1.text);
  assert.equal(r1.data.found, 3);
  assert.deepEqual(r1.data.imported.map(d => d.name).sort(), ['P5_tue_post', 'S1_fri_story']);
  assert.ok(r1.data.skipped.some(s => s.name === 'طلبات التصميم'));
  const r2 = await call('import_drive_folder', { folder_url: 'FOLDER_ID_1234567890ab' });
  assert.equal(r2.data.imported.length, 0);
  // التطبيق يرى الصندوق ويغيّر الحالة
  const app = (await api('GET', '/api/designs?status=pending')).body;
  const d = app.find(x => x.name === 'S1_fri_story');
  assert.ok(d.media.thumbnailUrl);
  const patched = await api('PATCH', `/api/designs/${d.id}`, { status: 'approved' });
  assert.equal(patched.body.status, 'approved');
  const del = await api('DELETE', `/api/designs/${app.find(x => x.name === 'P5_tue_post').id}`);
  assert.equal(del.status, 200);
});
