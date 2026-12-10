// Nova Social — الخادم الخلفي
import express from 'express';
import path from 'node:path';
import { createWriteStream, existsSync, mkdirSync, statSync, unlinkSync, readdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { config } from './config.js';
import { db, now, tx } from './db.js';
import { encrypt, decrypt, randomId, safeEqual } from './crypto.js';
import * as meta from './meta.js';
import { ingest, getMedia, mediaDir } from './media.js';
import { serializePost, validatePostInput, createPost, updatePost, deletePost, getPostRow } from './posts.js';
import { mountMcp } from './mcp.js';
import { listDesigns, getDesign, reviewDesign, serializeDesign, deleteDesign, importDriveFolder } from './designs.js';
import { startScheduler, tick } from './scheduler.js';
import { notify, apnsEnabled } from './apns.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

const uploadsDir = path.join(config.dataDir, 'uploads');
mkdirSync(uploadsDir, { recursive: true });

// ———————— ملفات الوسائط العامة (يجلبها خادم Meta عند النشر) ————————
app.use('/m', express.static(mediaDir(), {
  index: false, dotfiles: 'deny', fallthrough: false,
  setHeaders: (res) => { res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Robots-Tag', 'noindex'); },
}));

app.get('/health', (_req, res) => res.json({ ok: true, time: new Date().toISOString() }));
app.get('/', (_req, res) => res.type('text/plain').send('Nova Social server'));
app.get('/privacy', (_req, res) => res.type('html').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<body style="font-family:system-ui;max-width:640px;margin:40px auto;padding:0 16px;direction:rtl;line-height:1.8">
<h1>سياسة الخصوصية — Nova Social</h1>
<p>Nova Social تطبيق شخصي يستعمله مالكه وحده لجدولة منشوراته على صفحاته في فيسبوك وحساباته في إنستغرام. لا يجمع بيانات أي مستخدم آخر، ولا يبيع أو يشارك أي بيانات.</p>
<p>تُحفظ رموز الوصول مشفّرة على خادم المالك، وتُحذف الوسائط المرفوعة تلقائيًا بعد النشر. لحذف كل البيانات: افصل الحسابات من إعدادات التطبيق، أو راسل المالك.</p>
</body>`));

app.get('/data-deletion', (_req, res) => res.type('html').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<body style="font-family:system-ui;max-width:640px;margin:40px auto;padding:0 16px;direction:rtl;line-height:1.8">
<h1>حذف البيانات — Nova Social</h1>
<p>Nova Social تطبيق شخصي لا يستعمله إلا مالكه. لحذف كل البيانات المرتبطة بحسابك على فيسبوك وإنستغرام:</p>
<ol><li>افتح التطبيق ← الإعدادات ← «فصل كل الحسابات»؛ تُحذف رموز الوصول فورًا من الخادم.</li>
<li>أو أزل التطبيق من فيسبوك: الإعدادات والخصوصية ← الإعدادات ← تكاملات الأعمال ← Nova social ← إزالة.</li></ol>
<p>تُحذف ملفات الوسائط تلقائيًا بعد النشر. للاستفسار: ohaigoune@gmail.com</p>
<h2 dir="ltr" style="text-align:left">Data deletion</h2>
<p dir="ltr" style="text-align:left">Nova Social is a personal tool used only by its owner. To delete your data, use Settings → "Disconnect all accounts" in the app (access tokens are erased immediately), or remove the app from Facebook → Settings → Business integrations. Uploaded media is deleted automatically after publishing. Contact: ohaigoune@gmail.com</p>
</body>`));

// ———————— حماية واجهة API بمفتاح واحد ————————
function auth(req, res, next) {
  const h = req.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token || !safeEqual(token, config.adminToken)) return res.status(401).json({ error: 'مفتاح الدخول غير صحيح' });
  next();
}

const api = express.Router();
api.use(auth);
api.use(express.json({ limit: '1mb' }));

const err = (res, code, message) => res.status(code).json({ error: message });

// ———————— الحالة العامة ————————
api.get('/status', (_req, res) => {
  const u = db.prepare('SELECT name, updated_at FROM meta_user WHERE id=1').get();
  res.json({
    serverTime: new Date().toISOString(),
    metaConnected: !!u, metaUserName: u?.name || null,
    pushEnabled: apnsEnabled(),
    counts: Object.fromEntries(db.prepare('SELECT status, COUNT(*) c FROM posts GROUP BY status').all().map(r => [r.status, r.c])),
    accountsNeedingReconnect: db.prepare(`SELECT COUNT(*) c FROM accounts WHERE status != 'ok'`).get().c,
  });
});

// ———————— ربط Meta ————————
api.post('/meta/connect', (_req, res) => {
  const state = randomId(24);
  db.prepare('DELETE FROM oauth_states WHERE expires_at < ?').run(now());
  db.prepare('INSERT INTO oauth_states (state, expires_at) VALUES (?, ?)').run(state, now() + 15 * 60_000);
  res.json({ url: meta.loginDialogUrl(state), callbackScheme: config.appScheme });
});

app.get('/auth/meta/callback', async (req, res) => {
  const back = (params) => {
    const u = new URL(`${config.appScheme}://meta-connected`);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
    res.redirect(302, u.toString());
  };
  const { code, state, error_description: denied } = req.query;
  const row = state ? db.prepare('SELECT * FROM oauth_states WHERE state=?').get(String(state)) : null;
  if (!row || row.expires_at < now()) return back({ error: 'انتهت صلاحية طلب الربط، أعد المحاولة' });
  db.prepare('DELETE FROM oauth_states WHERE state=?').run(String(state));
  if (!code) return back({ error: denied || 'أُلغي الربط' });
  try {
    const { token, expiresIn } = await meta.exchangeCode(String(code));
    const { me, pages } = await meta.fetchPagesWithInstagram(token);
    const result = tx(() => {
      db.prepare(`INSERT INTO meta_user (id, fb_user_id, name, token_enc, expires_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET fb_user_id=excluded.fb_user_id, name=excluded.name, token_enc=excluded.token_enc,
        expires_at=excluded.expires_at, updated_at=excluded.updated_at`)
        .run(me.id, me.name, encrypt(token), now() + expiresIn * 1000, now());
      const seen = [];
      const upsert = db.prepare(`INSERT INTO accounts (id, platform, remote_id, page_id, name, username, picture_url, token_enc, status, enabled, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ok', 1, ?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, username=excluded.username, picture_url=excluded.picture_url,
        token_enc=excluded.token_enc, page_id=excluded.page_id, status='ok', updated_at=excluded.updated_at`);
      let fb = 0; let ig = 0;
      for (const p of pages) {
        const tasks = p.tasks || [];
        if (tasks.length && !tasks.some(t => ['CREATE_CONTENT', 'MANAGE'].includes(t))) continue;
        const enc = encrypt(p.access_token);
        upsert.run(`fb:${p.id}`, 'facebook', p.id, p.id, p.name, null, p.picture?.data?.url || null, enc, now());
        seen.push(`fb:${p.id}`); fb++;
        const iga = p.instagram_business_account;
        if (iga?.id) {
          upsert.run(`ig:${iga.id}`, 'instagram', iga.id, p.id, iga.name || iga.username || p.name, iga.username || null,
            iga.profile_picture_url || null, enc, now());
          seen.push(`ig:${iga.id}`); ig++;
        }
      }
      const stale = db.prepare('SELECT id FROM accounts').all().map(r => r.id).filter(id => !seen.includes(id));
      for (const id of stale) db.prepare(`UPDATE accounts SET status='needs_reconnect', updated_at=? WHERE id=?`).run(now(), id);
      return { fb, ig };
    });
    back({ ok: 1, pages: result.fb, instagram: result.ig });
  } catch (e) {
    console.error('meta callback', e);
    back({ error: e.message });
  }
});

// ———————— الحسابات ————————
const serializeAccount = (a) => ({
  id: a.id, platform: a.platform, name: a.name, username: a.username, pictureUrl: a.picture_url,
  pageId: a.page_id, status: a.status, enabled: !!a.enabled,
});

api.get('/accounts', (_req, res) => {
  res.json(db.prepare(`SELECT * FROM accounts ORDER BY platform, name`).all().map(serializeAccount));
});

api.patch('/accounts/:id', (req, res) => {
  const a = db.prepare('SELECT * FROM accounts WHERE id=?').get(req.params.id);
  if (!a) return err(res, 404, 'الحساب غير موجود');
  if (typeof req.body.enabled === 'boolean') {
    db.prepare('UPDATE accounts SET enabled=?, updated_at=? WHERE id=?').run(req.body.enabled ? 1 : 0, now(), a.id);
  }
  res.json(serializeAccount(db.prepare('SELECT * FROM accounts WHERE id=?').get(a.id)));
});

api.get('/accounts/:id/limit', async (req, res) => {
  const a = db.prepare('SELECT * FROM accounts WHERE id=?').get(req.params.id);
  if (!a || a.platform !== 'instagram') return err(res, 404, 'حساب إنستغرام غير موجود');
  res.json(await meta.igPublishingLimit({ igId: a.remote_id, token: decrypt(a.token_enc) }) || {});
});

api.delete('/meta', (_req, res) => {
  tx(() => {
    db.prepare('DELETE FROM accounts').run();
    db.prepare('DELETE FROM meta_user').run();
  });
  res.json({ ok: true });
});

// ———————— رفع الوسائط على أجزاء (يتجاوز حد 100MB في Cloudflare) ————————
api.post('/uploads', (req, res) => {
  const { filename = 'file', mimeType = '', size = 0 } = req.body || {};
  if (size > config.maxUploadMb * 1024 * 1024) return err(res, 413, `الحجم الأقصى ${config.maxUploadMb}MB`);
  const id = randomId(16);
  writeFileSync(path.join(uploadsDir, id), '');
  writeMeta(id, { filename, mimeType, size: Number(size) || 0, createdAt: now() });
  res.json({ uploadId: id, chunkSize: 16 * 1024 * 1024 });
});

const metaPath = (id) => path.join(uploadsDir, `${id}.json`);
function writeMeta(id, m) { writeFileSync(metaPath(id), JSON.stringify(m)); }
function readMeta(id) {
  try { return JSON.parse(readFileSync(metaPath(id), 'utf8')); } catch { return {}; }
}

api.put('/uploads/:id', express.raw({ type: '*/*', limit: '40mb' }), async (req, res) => {
  const id = req.params.id;
  if (!/^[\w-]{10,40}$/.test(id)) return err(res, 400, 'معرّف غير صالح');
  const file = path.join(uploadsDir, id);
  if (!existsSync(file)) return err(res, 404, 'جلسة الرفع غير موجودة');
  const offset = Number(req.query.offset || 0);
  const current = statSync(file).size;
  if (offset !== current) return res.status(409).json({ error: 'إزاحة غير متطابقة', received: current });
  await new Promise((resolve, reject) => {
    const ws = createWriteStream(file, { flags: 'a' });
    ws.on('error', reject); ws.on('finish', resolve);
    ws.end(req.body);
  });
  res.json({ received: statSync(file).size });
});

api.post('/uploads/:id/complete', async (req, res) => {
  const id = req.params.id;
  const file = path.join(uploadsDir, id);
  if (!/^[\w-]{10,}$/.test(id) || !existsSync(file)) return err(res, 404, 'جلسة الرفع غير موجودة');
  const m = readMeta(id);
  if (m.size && statSync(file).size !== m.size) return err(res, 400, 'الملف لم يكتمل رفعه');
  try {
    const media = await ingest(file, m.filename, m.mimeType);
    res.json(media);
  } catch (e) {
    console.error('ingest', e);
    err(res, 422, `تعذّر تجهيز الملف: ${e.message.slice(0, 200)}`);
  } finally {
    rmSync(metaPath(id), { force: true });
  }
});

// تنظيف جلسات الرفع المتروكة
setInterval(() => {
  for (const f of readdirSync(uploadsDir)) {
    const p = path.join(uploadsDir, f);
    try { if (now() - statSync(p).mtimeMs > 24 * 3600_000) unlinkSync(p); } catch { /* */ }
  }
}, 3600_000).unref();

api.get('/media/:id', (req, res) => {
  const m = getMedia(req.params.id);
  return m ? res.json(m) : err(res, 404, 'غير موجود');
});

// ———————— المنشورات ————————
api.get('/posts', (req, res) => {
  const { status, from, to } = req.query;
  const where = []; const args = [];
  if (status === 'scheduled') where.push(`status IN ('scheduled','publishing')`);
  else if (status === 'published') where.push(`status IN ('published','partial')`);
  else if (status === 'failed') where.push(`status IN ('failed','partial')`);
  if (from) { where.push('publish_at >= ?'); args.push(Date.parse(from)); }
  if (to) { where.push('publish_at < ?'); args.push(Date.parse(to)); }
  const rows = db.prepare(`SELECT * FROM posts ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY CASE WHEN status IN ('scheduled','publishing') THEN 0 ELSE 1 END,
    CASE WHEN status IN ('scheduled','publishing') THEN publish_at END ASC, publish_at DESC LIMIT 300`).all(...args);
  res.json(rows.map(serializePost));
});

api.get('/posts/:id', (req, res) => {
  const p = db.prepare('SELECT * FROM posts WHERE id=?').get(req.params.id);
  return p ? res.json(serializePost(p)) : err(res, 404, 'المنشور غير موجود');
});

api.post('/posts', (req, res) => {
  let v;
  try { v = validatePostInput(req.body); } catch (e) { return err(res, 400, e.message); }
  const row = createPost(v, 'app');
  if (req.body.publishNow) setTimeout(() => tick().catch(() => {}), 200);
  res.status(201).json(serializePost(row));
});

api.patch('/posts/:id', (req, res) => {
  const p = getPostRow(req.params.id);
  if (!p) return err(res, 404, 'المنشور غير موجود');
  if (!['scheduled', 'failed'].includes(p.status)) return err(res, 409, 'لا يمكن تعديل منشور قيد النشر أو منشور فعلًا');
  let v;
  try { v = validatePostInput(req.body, { partial: true, existing: p }); } catch (e) { return err(res, 400, e.message); }
  const row = updatePost(p, v);
  if (req.body.publishNow) setTimeout(() => tick().catch(() => {}), 200);
  res.json(serializePost(row));
});

api.post('/posts/:id/retry', (req, res) => {
  const p = db.prepare('SELECT * FROM posts WHERE id=?').get(req.params.id);
  if (!p) return err(res, 404, 'المنشور غير موجود');
  if (!['failed', 'partial'].includes(p.status)) return err(res, 409, 'لا توجد أهداف فاشلة لإعادة نشرها');
  tx(() => {
    db.prepare(`UPDATE post_targets SET status='pending', error=NULL, attempts=0, container_id=NULL, next_check_at=0, updated_at=?
      WHERE post_id=? AND status='failed'`).run(now(), p.id);
    db.prepare(`UPDATE posts SET status='publishing', finished_at=NULL, notified=0, updated_at=? WHERE id=?`).run(now(), p.id);
  });
  setTimeout(() => tick().catch(() => {}), 200);
  res.json(serializePost(db.prepare('SELECT * FROM posts WHERE id=?').get(p.id)));
});

api.delete('/posts/:id', async (req, res) => {
  const p = getPostRow(req.params.id);
  if (!p) return err(res, 404, 'المنشور غير موجود');
  if (p.status === 'publishing') return err(res, 409, 'المنشور قيد النشر الآن، انتظر لحظة');
  await deletePost(p);
  res.json({ ok: true });
});

// ———————— صندوق التصاميم ————————
api.get('/designs', (req, res) => {
  res.json(listDesigns({ status: String(req.query.status || 'all') }).map(serializeDesign));
});

api.patch('/designs/:id', (req, res) => {
  const d = getDesign(req.params.id);
  if (!d) return err(res, 404, 'التصميم غير موجود');
  try {
    res.json(serializeDesign(reviewDesign(d, { status: req.body?.status, note: req.body?.note, name: req.body?.name })));
  } catch (e) { err(res, 400, e.message); }
});

api.delete('/designs/:id', async (req, res) => {
  const d = getDesign(req.params.id);
  if (!d) return err(res, 404, 'التصميم غير موجود');
  await deleteDesign(d);
  res.json({ ok: true });
});

api.post('/designs/import-drive', async (req, res) => {
  try {
    const r = await importDriveFolder(String(req.body?.folderUrl || ''));
    res.json({ found: r.found, imported: r.imported.map(serializeDesign), skipped: r.skipped, failed: r.failed });
  } catch (e) { err(res, 400, e.message); }
});

// ———————— الأجهزة والإشعارات ————————
api.post('/devices', (req, res) => {
  const token = String(req.body?.token || '');
  const env = req.body?.env === 'sandbox' ? 'sandbox' : 'production';
  if (!/^[0-9a-f]{32,200}$/i.test(token)) return err(res, 400, 'رمز جهاز غير صالح');
  db.prepare(`INSERT INTO devices (token, env, created_at) VALUES (?, ?, ?) ON CONFLICT(token) DO UPDATE SET env=excluded.env`)
    .run(token, env, now());
  res.json({ ok: true, pushEnabled: apnsEnabled() });
});

api.post('/devices/test', async (_req, res) => {
  if (!apnsEnabled()) return err(res, 400, 'إشعارات آبل غير مُعدّة على الخادم (APNS_*)');
  const results = await notify({ title: 'Nova Social', body: 'الإشعارات تعمل ✅' });
  res.json({ results });
});

app.use('/api', api);

// ———————— موصل Claude (MCP + OAuth) ————————
mountMcp(app);

// معالج الأخطاء العام
app.use((e, _req, res, _next) => {
  if (e.status === 404 || e.statusCode === 404) return res.status(404).end();
  if (e.type === 'entity.too.large') return err(res, 413, 'الجزء المرفوع كبير جدًا');
  console.error(e);
  err(res, 500, 'خطأ داخلي في الخادم');
});

app.listen(config.port, () => {
  console.log(`Nova Social server on :${config.port} — ${config.publicUrl}`);
  startScheduler();
});
