// موصل Claude: خادم MCP (Streamable HTTP، ردود JSON) + تسجيل دخول OAuth 2.1 بكلمة سر واحدة
// المالك وحده يدخل: Claude يفتح صفحة /oauth/authorize ويكتب المالك كلمة السر MCP_PASSWORD مرة واحدة.
import express from 'express';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { config } from './config.js';
import { db, now } from './db.js';
import { decrypt, randomId, safeEqual } from './crypto.js';
import * as meta from './meta.js';
import { serializePost, validatePostInput, createPost, updatePost, deletePost, getPostRow, FORMATS } from './posts.js';
import { startDriveJob, getDriveJob } from './fetchmedia.js';
import { tick } from './scheduler.js';
import { designFromBase64, designFromDrive, importDriveFolder, listDesigns, getDesign, reviewDesign, serializeDesign, designPreview, DESIGN_STATUSES } from './designs.js';

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ACCESS_TTL = 30 * 86400_000;
const REFRESH_TTL = 365 * 86400_000;
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const TZ = 'Africa/Algiers';

const enabled = () => !!config.mcpPassword;
const mcpUrl = () => `${config.publicUrl}/mcp`;
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const algiers = (ms) => new Date(ms).toLocaleString('sv-SE', { timeZone: TZ }).replace(' ', 'T') + '+01:00';

// ———————— حماية من تخمين كلمة السر ————————
const failures = { list: [] };
function locked() {
  failures.list = failures.list.filter(t => now() - t < 15 * 60_000);
  return failures.list.length >= 10;
}

// ———————— OAuth ————————
function redirectAllowed(uri) {
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    return config.mcpRedirectPrefixes.some(p => uri === p || uri.startsWith(p.endsWith('/') ? p : `${p}?`) || uri.startsWith(`${p}/`));
  } catch { return false; }
}

function issueTokens(clientId) {
  const access = `nsa_${randomId(40)}`;
  const refresh = `nsr_${randomId(40)}`;
  const ins = db.prepare('INSERT INTO mcp_tokens (token_hash, kind, client_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)');
  ins.run(sha(access), 'access', clientId, now() + ACCESS_TTL, now());
  ins.run(sha(refresh), 'refresh', clientId, now() + REFRESH_TTL, now());
  db.prepare('DELETE FROM mcp_tokens WHERE expires_at < ?').run(now());
  return { access_token: access, token_type: 'Bearer', expires_in: Math.floor(ACCESS_TTL / 1000), refresh_token: refresh };
}

function authorizePage({ params, error }) {
  const hidden = Object.entries(params).map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`).join('');
  return `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Nova Social — ربط Claude</title>
<body style="font-family:system-ui;background:#0B1C35;color:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0">
<form method="post" action="/oauth/authorize" style="background:#1C3A63;padding:28px;border-radius:18px;max-width:380px;width:90%;border:1px solid #C29B45">
<h1 style="font-size:22px;margin:0 0 8px;color:#E6CF95">ربط Claude بـ Nova Social</h1>
<p style="line-height:1.7;margin:0 0 16px">سيتمكّن Claude من رفع الملفات وجدولة المنشورات على صفحاتك وحساب إنستغرام. اكتب كلمة سر الموصل التي ظهرت لك عند تثبيت الخادم.</p>
${error ? `<p style="background:#7a1f1f;padding:10px;border-radius:10px">${escapeHtml(error)}</p>` : ''}
${hidden}
<input name="password" type="password" autocomplete="current-password" required autofocus placeholder="كلمة سر الموصل"
 style="width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:0;font-size:16px;direction:ltr">
<button type="submit" style="margin-top:14px;width:100%;padding:12px;border-radius:10px;border:0;background:#C29B45;color:#0B1C35;font-size:17px;font-weight:700">سماح</button>
</form></body></html>`;
}

const AUTH_PARAMS = ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'];

function checkAuthorizeParams(q) {
  const client = db.prepare('SELECT * FROM mcp_clients WHERE client_id=?').get(String(q.client_id || ''));
  if (!client) return 'عميل غير معروف — احذف الموصل من Claude وأضفه من جديد';
  const uris = JSON.parse(client.redirect_uris);
  if (!uris.includes(String(q.redirect_uri || ''))) return 'عنوان العودة غير مسجّل';
  if (q.response_type !== 'code') return 'response_type غير مدعوم';
  if (q.code_challenge_method !== 'S256' || !/^[\w-]{43,128}$/.test(String(q.code_challenge || ''))) return 'PKCE (S256) مطلوب';
  return null;
}

function securityHeaders(res) {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://claude.ai https://claude.com; frame-ancestors 'none'");
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
}

// ———————— أدوات MCP ————————
const accountView = (a) => ({
  account_id: a.id, platform: a.platform, name: a.name, username: a.username || undefined,
  enabled_in_app: !!a.enabled, status: a.status === 'ok' ? 'ok' : 'needs_reconnect',
});

const postView = (p) => {
  const s = serializePost(p);
  return {
    post_id: s.id, status: s.status, format: s.format, publish_at: algiers(p.publish_at),
    caption: s.caption.length > 160 ? `${s.caption.slice(0, 160)}…` : s.caption,
    media: s.media ? { media_id: s.media.id, kind: s.media.kind, duration: s.media.duration || undefined } : null,
    carousel: s.items.length ? s.items.map(m => m.id) : undefined,
    targets: s.targets.map(t => ({ account_id: t.accountId, account: t.accountName, status: t.status, permalink: t.permalink || undefined, error: t.error || undefined })),
    source: s.source,
  };
};

const mediaView = (m) => m && ({
  media_id: m.id, kind: m.kind, width: m.width, height: m.height,
  duration_seconds: m.duration ? Math.round(m.duration * 10) / 10 : undefined,
  size_mb: m.size ? Math.round(m.size / 104857.6) / 10 : undefined,
  vertical: m.width && m.height ? m.height > m.width : undefined,
});

const TOOLS = [
  {
    name: 'get_status',
    description: 'حالة Nova Social: وقت الخادم بتوقيت الجزائر، عدد المنشورات حسب الحالة، والحصة المتبقية للنشر في إنستغرام خلال 24 ساعة.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, title: 'حالة النظام' },
  },
  {
    name: 'list_accounts',
    description: 'قائمة صفحات فيسبوك وحسابات إنستغرام المرتبطة. استعمل account_id منها في الجدولة. الحسابات ذات enabled_in_app=false أطفأها المالك في التطبيق: لا تنشر عليها إلا إذا طلب ذلك صراحة.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, title: 'الحسابات المرتبطة' },
  },
  {
    name: 'add_media_from_drive',
    description: 'ينزّل صورة أو فيديو من رابط Google Drive (يجب أن يكون الملف مشاركًا «أي شخص لديه الرابط») إلى الخادم ويجهّزه للنشر. يرجع media_id حين يجهز؛ وإن طال التجهيز يرجع job_id فاستعمل get_media_job. الوسيط غير المجدول يُحذف بعد 3 أيام، فاجدوله مباشرة. يمكن استعمال نفس media_id في أكثر من منشور (مثلًا ريل وستوري).',
    inputSchema: {
      type: 'object', required: ['url'], additionalProperties: false,
      properties: { url: { type: 'string', description: 'رابط الملف في Google Drive أو معرّفه' } },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true, title: 'جلب ملف من Drive' },
  },
  {
    name: 'get_media_job',
    description: 'حالة تنزيل/تجهيز ملف بدأ بـ add_media_from_drive.',
    inputSchema: { type: 'object', required: ['job_id'], additionalProperties: false, properties: { job_id: { type: 'string' } } },
    annotations: { readOnlyHint: true, title: 'حالة تجهيز الملف' },
  },
  {
    name: 'schedule_posts',
    description: `يجدول منشورًا أو عدة منشورات (حتى 60 في كل نداء). لا تستعمله إلا بعد أن يوافق المالك على الخطة المعروضة عليه.
- format: "feed" (صورة أو ريل للفيديو) أو "story" (ستوري؛ فيديو حتى 60 ثانية، والوصف لا يظهر في الستوري).
- كاروسيل: ضع media_ids (من 2 إلى 10 صور بالترتيب) بدل media_id، مع format="feed". يُنشر ألبومًا في إنستغرام ومنشورًا متعدد الصور في فيسبوك. صور فقط.
- publish_at: بصيغة ISO مع المنطقة الزمنية، والمالك في الجزائر (+01:00)، مثل 2027-01-05T19:00:00+01:00. أو publish_now=true للنشر فورًا.
- account_ids من list_accounts. يرجع لكل عنصر post_id أو سبب الخطأ.`,
    inputSchema: {
      type: 'object', required: ['posts'], additionalProperties: false,
      properties: {
        posts: {
          type: 'array', minItems: 1, maxItems: 60,
          items: {
            type: 'object', required: ['account_ids'], additionalProperties: false,
            properties: {
              media_id: { type: 'string', description: 'معرّف الوسيط، أو استعمل design_id أو media_ids' },
              media_ids: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 10, description: 'كاروسيل: صور بالترتيب (2–10)' },
              design_id: { type: 'string', description: 'بديل عن media_id: تصميم معتمد من الصندوق' },
              account_ids: { type: 'array', items: { type: 'string' }, minItems: 1 },
              format: { type: 'string', enum: FORMATS, default: 'feed' },
              caption: { type: 'string', description: 'النص (حتى 2200 حرف و30 وسمًا)' },
              publish_at: { type: 'string', description: 'ISO 8601 مع المنطقة الزمنية' },
              publish_now: { type: 'boolean' },
            },
          },
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true, title: 'جدولة منشورات' },
  },
  {
    name: 'list_posts',
    description: 'المنشورات المجدولة أو المنشورة أو الفاشلة، مع المواعيد بتوقيت الجزائر.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        status: { type: 'string', enum: ['scheduled', 'published', 'failed', 'all'], default: 'scheduled' },
        from: { type: 'string', description: 'ISO — من تاريخ' },
        to: { type: 'string', description: 'ISO — إلى تاريخ' },
        format: { type: 'string', enum: FORMATS },
        limit: { type: 'integer', minimum: 1, maximum: 300, default: 100 },
      },
    },
    annotations: { readOnlyHint: true, title: 'قائمة المنشورات' },
  },
  {
    name: 'update_post',
    description: 'يعدّل منشورًا مجدولًا أو فاشلًا (النص، الموعد، الحسابات، النوع، الوسيط، أو صور الكاروسيل media_ids). المنشور الفاشل يعود مجدولًا.',
    inputSchema: {
      type: 'object', required: ['post_id'], additionalProperties: false,
      properties: {
        post_id: { type: 'string' }, caption: { type: 'string' }, publish_at: { type: 'string' },
        account_ids: { type: 'array', items: { type: 'string' } }, format: { type: 'string', enum: FORMATS },
        media_id: { type: 'string' },
        media_ids: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 10, description: 'يحوّل المنشور إلى كاروسيل (صور بالترتيب)' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, title: 'تعديل منشور' },
  },
  {
    name: 'cancel_post',
    description: 'يلغي منشورًا مجدولًا (يحذفه من الجدولة فقط). لا يحذف شيئًا من فيسبوك أو إنستغرام. استعمله فقط بطلب من المالك.',
    inputSchema: { type: 'object', required: ['post_id'], additionalProperties: false, properties: { post_id: { type: 'string' } } },
    annotations: { readOnlyHint: false, destructiveHint: true, title: 'إلغاء منشور' },
  },
  {
    name: 'submit_design',
    description: 'للرسّام (ChatGPT): يرفع تصميمًا جديدًا (صورة أو فيديو قصير) إلى صندوق التصاميم في Nova Social لينتظر مراجعة Claude والمالك. أرسل الصورة كاملة بصيغة base64 (PNG أو JPEG أو WEBP، حتى 20MB) في image_base64، أو رابط Drive مشارك في drive_url. سمِّ الملف بالاسم المطلوب في التعليمات (مثل S1_fri_story). لا تُنشر الصورة إلا بعد اعتمادها.',
    inputSchema: {
      type: 'object', required: ['name'], additionalProperties: false,
      properties: {
        name: { type: 'string', description: 'اسم التصميم، مثل S1_fri_story أو P3_sun_post' },
        image_base64: { type: 'string', description: 'محتوى الصورة base64 (يُقبل أيضًا data:image/png;base64,...)' },
        drive_url: { type: 'string', description: 'بديل: رابط ملف Google Drive مشارك' },
        note: { type: 'string', description: 'ملاحظة قصيرة: الفكرة، المقاس، أين يُستعمل' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, title: 'رفع تصميم إلى الصندوق' },
  },
  {
    name: 'list_designs',
    description: 'قائمة التصاميم في الصندوق مع حالتها: pending (تنتظر المراجعة)، approved (معتمدة)، rejected (مرفوضة)، used (جُدولت).',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { status: { type: 'string', enum: [...DESIGN_STATUSES, 'all'], default: 'pending' }, limit: { type: 'integer', minimum: 1, maximum: 300 } },
    },
    annotations: { readOnlyHint: true, title: 'صندوق التصاميم' },
  },
  {
    name: 'view_design',
    description: 'يعرض صورة تصميم من الصندوق لمراجعتها بصريًا (للفيديو تُعرض الصورة المصغّرة).',
    inputSchema: { type: 'object', required: ['design_id'], additionalProperties: false, properties: { design_id: { type: 'string' } } },
    annotations: { readOnlyHint: true, title: 'معاينة تصميم' },
  },
  {
    name: 'review_design',
    description: 'لـ Claude: يعتمد تصميمًا (approved) أو يرفضه (rejected) مع ملاحظة نقدية يقرؤها الرسّام والمالك.',
    inputSchema: {
      type: 'object', required: ['design_id', 'status'], additionalProperties: false,
      properties: { design_id: { type: 'string' }, status: { type: 'string', enum: ['approved', 'rejected', 'pending'] }, note: { type: 'string' }, name: { type: 'string' } },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, title: 'مراجعة تصميم' },
  },
  {
    name: 'import_drive_folder',
    description: 'لـ Claude: يستورد كل الصور والفيديوهات الجديدة من مجلد Google Drive مشارك («أي شخص لديه الرابط») إلى صندوق التصاميم. الملفات المستوردة سابقًا تُتجاوز.',
    inputSchema: { type: 'object', required: ['folder_url'], additionalProperties: false, properties: { folder_url: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 50, default: 30 } } },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true, title: 'استيراد مجلد Drive' },
  },
];

async function waitJob(job, ms) {
  await Promise.race([job.promise, new Promise(r => setTimeout(r, ms))]);
  if (job.status === 'ready') return { status: 'ready', media: mediaView(job.media) };
  if (job.status === 'failed') throw new Error(job.error);
  return { status: 'processing', job_id: job.id, note: 'الملف كبير ويُجهَّز الآن — استعمل get_media_job بعد قليل' };
}

const HANDLERS = {
  async get_status() {
    const accounts = db.prepare('SELECT * FROM accounts ORDER BY platform, name').all();
    const quotas = [];
    for (const a of accounts.filter(x => x.platform === 'instagram' && x.status === 'ok')) {
      const q = await meta.igPublishingLimit({ igId: a.remote_id, token: decrypt(a.token_enc) });
      if (q) quotas.push({ account_id: a.id, used_24h: q.quota_usage, limit_24h: q.config?.quota_total });
    }
    return {
      server_time_algiers: algiers(now()),
      posts_by_status: Object.fromEntries(db.prepare('SELECT status, COUNT(*) c FROM posts GROUP BY status').all().map(r => [r.status, r.c])),
      next_scheduled: db.prepare(`SELECT publish_at FROM posts WHERE status='scheduled' ORDER BY publish_at LIMIT 1`).get()?.publish_at
        ? algiers(db.prepare(`SELECT publish_at FROM posts WHERE status='scheduled' ORDER BY publish_at LIMIT 1`).get().publish_at) : null,
      accounts_needing_reconnect: accounts.filter(a => a.status !== 'ok').map(a => a.name),
      instagram_quota: quotas,
    };
  },
  async list_accounts() {
    return { accounts: db.prepare('SELECT * FROM accounts ORDER BY platform, name').all().map(accountView) };
  },
  async add_media_from_drive({ url }) {
    const job = startDriveJob(url, path.join(config.dataDir, 'uploads'));
    return waitJob(job, 40_000);
  },
  async get_media_job({ job_id }) {
    const job = getDriveJob(job_id);
    if (!job) throw new Error('المهمة غير موجودة (ربما أُعيد تشغيل الخادم) — أعد add_media_from_drive');
    return waitJob(job, 20_000);
  },
  async schedule_posts({ posts }) {
    if (!Array.isArray(posts) || !posts.length) throw new Error('posts فارغة');
    if (posts.length > 60) throw new Error('60 منشورًا على الأكثر في كل نداء');
    const results = [];
    let soon = false;
    for (const [i, it] of posts.entries()) {
      try {
        let mediaId = it.media_id;
        let design = null;
        if (it.design_id) {
          design = getDesign(it.design_id);
          if (!design) throw new Error('التصميم غير موجود');
          if (!['approved', 'used'].includes(design.status)) throw new Error('التصميم لم يُعتمد بعد — راجعه أولًا');
          mediaId = design.media_id;
        }
        const v = validatePostInput({
          mediaId, mediaIds: it.media_ids, accountIds: it.account_ids, caption: it.caption ?? '',
          format: it.format ?? 'feed', publishAt: it.publish_at, publishNow: !!it.publish_now,
        });
        const row = createPost(v, 'claude');
        if (design) reviewDesign(design, { status: 'used' });
        if (row.publish_at < now() + 60_000) soon = true;
        results.push({ index: i, ok: true, post_id: row.id, publish_at: algiers(row.publish_at), format: row.format });
      } catch (e) {
        results.push({ index: i, ok: false, error: e.message });
      }
    }
    if (soon) setTimeout(() => tick().catch(() => {}), 200);
    return { scheduled: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results };
  },
  async list_posts({ status = 'scheduled', from, to, format, limit = 100 } = {}) {
    const where = []; const args = [];
    if (status === 'scheduled') where.push(`status IN ('scheduled','publishing')`);
    else if (status === 'published') where.push(`status IN ('published','partial')`);
    else if (status === 'failed') where.push(`status IN ('failed','partial')`);
    if (from) { const t = Date.parse(from); if (Number.isNaN(t)) throw new Error('from غير صالح'); where.push('publish_at >= ?'); args.push(t); }
    if (to) { const t = Date.parse(to); if (Number.isNaN(t)) throw new Error('to غير صالح'); where.push('publish_at < ?'); args.push(t); }
    if (format) { where.push('format = ?'); args.push(format); }
    const order = status === 'scheduled' ? 'publish_at ASC' : 'publish_at DESC';
    const rows = db.prepare(`SELECT * FROM posts ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT ?`)
      .all(...args, Math.min(Math.max(Number(limit) || 100, 1), 300));
    return { count: rows.length, posts: rows.map(postView) };
  },
  async update_post({ post_id, caption, publish_at, account_ids, format, media_id, media_ids }) {
    const p = getPostRow(post_id);
    if (!p) throw new Error('المنشور غير موجود');
    if (!['scheduled', 'failed'].includes(p.status)) throw new Error('لا يمكن تعديل منشور قيد النشر أو منشور فعلًا');
    const body = {};
    if (caption !== undefined) body.caption = caption;
    if (publish_at !== undefined) body.publishAt = publish_at;
    if (account_ids !== undefined) body.accountIds = account_ids;
    if (format !== undefined) body.format = format;
    if (media_id !== undefined) body.mediaId = media_id;
    if (media_ids !== undefined) body.mediaIds = media_ids;
    const v = validatePostInput(body, { partial: true, existing: p });
    return { ok: true, post: postView(updatePost(p, v)) };
  },
  async cancel_post({ post_id }) {
    const p = getPostRow(post_id);
    if (!p) throw new Error('المنشور غير موجود');
    if (!['scheduled', 'failed'].includes(p.status)) throw new Error('هذا المنشور نُشر أو قيد النشر — لا يُلغى من هنا');
    await deletePost(p);
    return { ok: true, cancelled: post_id };
  },
  async submit_design({ name, image_base64, drive_url, note }) {
    if (!image_base64 && !drive_url) throw new Error('أرسل image_base64 أو drive_url');
    const d = image_base64
      ? await designFromBase64({ data: image_base64, name, note, source: 'chatgpt' })
      : await designFromDrive({ url: drive_url, name, note, source: 'chatgpt' });
    const s = serializeDesign(d);
    return { ok: true, design_id: s.id, name: s.name, status: s.status, kind: s.media?.kind, width: s.media?.width, height: s.media?.height };
  },
  async list_designs({ status = 'pending', limit } = {}) {
    const rows = listDesigns({ status, limit }).map(serializeDesign);
    return {
      count: rows.length,
      designs: rows.map(d => ({ design_id: d.id, name: d.name, status: d.status, source: d.source, note: d.note || undefined,
        kind: d.media?.kind, width: d.media?.width, height: d.media?.height, created_at: algiers(Date.parse(d.createdAt)) })),
    };
  },
  async view_design({ design_id }) {
    const d = getDesign(design_id);
    if (!d) throw new Error('التصميم غير موجود');
    const p = await designPreview(d);
    const s = serializeDesign(d);
    return { __content: [
      { type: 'text', text: JSON.stringify({ design_id: s.id, name: s.name, status: s.status, note: s.note, kind: s.media?.kind, width: s.media?.width, height: s.media?.height }) },
      { type: 'image', data: p.data, mimeType: p.mimeType },
    ] };
  },
  async review_design({ design_id, status, note, name }) {
    const d = getDesign(design_id);
    if (!d) throw new Error('التصميم غير موجود');
    const s = serializeDesign(reviewDesign(d, { status, note, name }));
    return { ok: true, design_id: s.id, name: s.name, status: s.status, note: s.note };
  },
  async import_drive_folder({ folder_url, limit }) {
    const r = await importDriveFolder(folder_url, { limit });
    return {
      found: r.found,
      imported: r.imported.map(d => ({ design_id: d.id, name: d.name })),
      skipped: r.skipped, failed: r.failed,
    };
  },
};

const INSTRUCTIONS = `Nova Social هو نظام النشر الخاص بالدكتور حيقون أسامة (أستاذ اللغة العربية، الجزائر) على صفحاته في فيسبوك وحسابه في إنستغرام.
- كل المواعيد بتوقيت الجزائر (+01:00). اكتب publish_at دائمًا مع +01:00.
- الملفات تأتي من Google Drive بروابط مشاركة: add_media_from_drive ثم schedule_posts.
- اعرض الخطة كاملة على المالك (الموعد، الحساب، النوع، النص) وانتظر موافقته قبل schedule_posts.
- الستوري: format="story"، فيديو حتى 60 ثانية، بلا وصف ظاهر. الريل: فيديو مع format="feed".
- لا تنشر على حساب enabled_in_app=false إلا بطلب صريح.`;

// الرسّام (ChatGPT) يرى أدوات التصاميم فقط؛ الجدولة والنشر لـ Claude وحده
const DESIGNER_TOOLS = new Set(['submit_design', 'list_designs', 'view_design', 'list_accounts', 'get_status']);
const DESIGNER_INSTRUCTIONS = `أنت الرسّام في فريق Nova Social للدكتور حيقون أسامة. ارسم التصاميم المطلوبة ثم ارفع كل واحدة بأداة submit_design (base64 كاملًا، بالاسم المطلوب). لا تكتب أي نص عربي داخل الصور. Claude هو من يراجع ويعتمد ويجدول، فلا تحاول النشر.`;

async function handleRpc(msg, role = 'captain') {
  const { id, method, params } = msg || {};
  const isNotification = id === undefined || id === null;
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  const error = (code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== '2.0' || typeof method !== 'string') return error(-32600, 'Invalid Request');
  if (isNotification) return null;
  switch (method) {
    case 'initialize': {
      const v = PROTOCOL_VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[1];
      return reply({
        protocolVersion: v, capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'nova-social', title: 'Nova Social', version: '1.2.0' },
        instructions: role === 'designer' ? DESIGNER_INSTRUCTIONS : INSTRUCTIONS,
      });
    }
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: role === 'designer' ? TOOLS.filter(t => DESIGNER_TOOLS.has(t.name)) : TOOLS });
    case 'tools/call': {
      const name = params?.name;
      const fn = HANDLERS[name];
      if (!fn || (role === 'designer' && !DESIGNER_TOOLS.has(name))) return error(-32602, `Unknown tool: ${name}`);
      try {
        const out = await fn(params?.arguments || {});
        if (out && out.__content) return reply({ content: out.__content });
        return reply({ content: [{ type: 'text', text: JSON.stringify(out, null, 1) }], structuredContent: out });
      } catch (e) {
        return reply({ content: [{ type: 'text', text: `خطأ: ${e.message}` }], isError: true });
      }
    }
    default: return error(-32601, `Method not found: ${method}`);
  }
}

// يرجع دور العميل: captain (Claude) أو designer (ChatGPT)، أو null إن كان الرمز غير صالح
function bearerRole(req) {
  const h = req.get('authorization') || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!t) return null;
  const row = db.prepare(`SELECT t.expires_at, c.redirect_uris FROM mcp_tokens t LEFT JOIN mcp_clients c ON c.client_id = t.client_id
    WHERE t.token_hash=? AND t.kind='access'`).get(sha(t));
  if (!row || row.expires_at <= now()) return null;
  const uris = JSON.parse(row.redirect_uris || '[]');
  return uris.some(u => /^https:\/\/(chatgpt\.com|chat\.openai\.com)\//.test(u)) ? 'designer' : 'captain';
}
const bearerOk = (req) => !!bearerRole(req);

export function mountMcp(app) {
  const r = express.Router();
  const off = (_req, res, next) => (enabled() ? next() : res.status(503).json({ error: 'موصل Claude غير مفعّل على الخادم (MCP_PASSWORD)' }));
  const cors = (_req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, mcp-protocol-version, mcp-session-id');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
    next();
  };
  const scoped = ['/mcp', '/oauth', '/.well-known'];
  r.use(scoped, off, cors);
  r.options(scoped.map(p => `${p}*`), (_req, res) => res.status(204).end());

  const prm = (_req, res) => res.json({
    resource: mcpUrl(), authorization_servers: [config.publicUrl], bearer_methods_supported: ['header'],
    resource_name: 'Nova Social',
  });
  r.get('/.well-known/oauth-protected-resource', prm);
  r.get('/.well-known/oauth-protected-resource/mcp', prm);

  const asMeta = (_req, res) => res.json({
    issuer: config.publicUrl,
    authorization_endpoint: `${config.publicUrl}/oauth/authorize`,
    token_endpoint: `${config.publicUrl}/oauth/token`,
    registration_endpoint: `${config.publicUrl}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['nova'],
  });
  r.get('/.well-known/oauth-authorization-server', asMeta);
  r.get('/.well-known/openid-configuration', asMeta);

  r.post('/oauth/register', express.json({ limit: '20kb' }), (req, res) => {
    const uris = Array.isArray(req.body?.redirect_uris) ? req.body.redirect_uris.map(String) : [];
    if (!uris.length || !uris.every(redirectAllowed)) {
      return res.status(400).json({ error: 'invalid_redirect_uri', error_description: 'Only Claude callback URLs are allowed' });
    }
    const count = db.prepare('SELECT COUNT(*) c FROM mcp_clients').get().c;
    if (count >= 50) db.prepare('DELETE FROM mcp_clients WHERE client_id IN (SELECT client_id FROM mcp_clients ORDER BY created_at LIMIT 10)').run();
    const clientId = `nsc_${randomId(24)}`;
    db.prepare('INSERT INTO mcp_clients (client_id, name, redirect_uris, created_at) VALUES (?, ?, ?, ?)')
      .run(clientId, String(req.body?.client_name || 'Claude').slice(0, 100), JSON.stringify(uris), now());
    res.status(201).json({
      client_id: clientId, client_id_issued_at: Math.floor(now() / 1000), redirect_uris: uris,
      token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
      client_name: req.body?.client_name || 'Claude',
    });
  });

  r.get('/oauth/authorize', (req, res) => {
    securityHeaders(res);
    const problem = checkAuthorizeParams(req.query);
    const params = Object.fromEntries(AUTH_PARAMS.filter(k => req.query[k] !== undefined).map(k => [k, String(req.query[k])]));
    if (problem) return res.status(400).type('html').send(authorizePage({ params: {}, error: problem }).replace(/<input name="password"[\s\S]*?<\/button>/, ''));
    res.type('html').send(authorizePage({ params }));
  });

  r.post('/oauth/authorize', express.urlencoded({ extended: false, limit: '20kb' }), (req, res) => {
    securityHeaders(res);
    const q = req.body || {};
    const problem = checkAuthorizeParams(q);
    const params = Object.fromEntries(AUTH_PARAMS.filter(k => q[k] !== undefined).map(k => [k, String(q[k])]));
    if (problem) return res.status(400).type('html').send(authorizePage({ params: {}, error: problem }));
    if (locked()) return res.status(429).type('html').send(authorizePage({ params, error: 'محاولات خاطئة كثيرة — انتظر 15 دقيقة' }));
    if (!safeEqual(String(q.password || ''), config.mcpPassword)) {
      failures.list.push(now());
      return res.status(401).type('html').send(authorizePage({ params, error: 'كلمة السر غير صحيحة' }));
    }
    const code = randomId(32);
    db.prepare('DELETE FROM mcp_codes WHERE expires_at < ?').run(now());
    db.prepare('INSERT INTO mcp_codes (code_hash, client_id, redirect_uri, challenge, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(sha(code), q.client_id, q.redirect_uri, q.code_challenge, now() + 5 * 60_000);
    const u = new URL(q.redirect_uri);
    u.searchParams.set('code', code);
    if (q.state) u.searchParams.set('state', q.state);
    res.redirect(302, u.toString());
  });

  r.post('/oauth/token', express.urlencoded({ extended: false, limit: '20kb' }), express.json({ limit: '20kb' }), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const b = req.body || {};
    const bad = (error, d, code = 400) => res.status(code).json({ error, error_description: d });
    if (b.grant_type === 'authorization_code') {
      const row = db.prepare('SELECT * FROM mcp_codes WHERE code_hash=?').get(sha(b.code || ''));
      if (row) db.prepare('DELETE FROM mcp_codes WHERE code_hash=?').run(row.code_hash); // استعمال واحد
      if (!row || row.expires_at < now()) return bad('invalid_grant', 'code expired or invalid');
      if (b.client_id && b.client_id !== row.client_id) return bad('invalid_grant', 'client mismatch');
      if (b.redirect_uri && b.redirect_uri !== row.redirect_uri) return bad('invalid_grant', 'redirect_uri mismatch');
      const verifier = String(b.code_verifier || '');
      if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return bad('invalid_grant', 'code_verifier required');
      if (!safeEqual(b64url(createHash('sha256').update(verifier).digest()), row.challenge)) return bad('invalid_grant', 'PKCE failed');
      return res.json(issueTokens(row.client_id));
    }
    if (b.grant_type === 'refresh_token') {
      const row = db.prepare(`SELECT * FROM mcp_tokens WHERE token_hash=? AND kind='refresh'`).get(sha(b.refresh_token || ''));
      if (!row || row.expires_at < now()) return bad('invalid_grant', 'refresh token invalid');
      db.prepare('DELETE FROM mcp_tokens WHERE token_hash=?').run(row.token_hash); // تدوير
      return res.json(issueTokens(row.client_id));
    }
    return bad('unsupported_grant_type', 'unsupported grant_type');
  });

  const unauthorized = (res) => {
    res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${config.publicUrl}/.well-known/oauth-protected-resource"`);
    res.status(401).json({ error: 'unauthorized' });
  };

  r.post('/mcp', express.json({ limit: '32mb' }), async (req, res) => {
    const role = bearerRole(req);
    if (!role) return unauthorized(res);
    const body = req.body;
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map(m => handleRpc(m, role)))).filter(Boolean);
      return out.length ? res.json(out) : res.status(202).end();
    }
    const out = await handleRpc(body, role);
    if (!out) return res.status(202).end();
    res.json(out);
  });
  r.get('/mcp', (req, res) => (bearerOk(req) ? res.status(405).set('Allow', 'POST').end() : unauthorized(res)));
  r.delete('/mcp', (_req, res) => res.status(405).set('Allow', 'POST').end());

  app.use(r);
}
