// منطق المنشورات المشترك بين واجهة التطبيق (API) وموصل Claude (MCP)
import { db, now, tx } from './db.js';
import { randomId } from './crypto.js';
import { serializeMedia, removeMediaFiles } from './media.js';

export const FORMATS = ['feed', 'story'];
export const STORY_MAX_VIDEO_SECONDS = 60;

export function serializePost(p) {
  const media = p.media_id ? db.prepare('SELECT * FROM media WHERE id=?').get(p.media_id) : null;
  const targets = db.prepare(`SELECT t.*, a.platform, a.name, a.username, a.picture_url FROM post_targets t
    LEFT JOIN accounts a ON a.id = t.account_id WHERE t.post_id=? ORDER BY a.platform`).all(p.id);
  return {
    id: p.id, caption: p.caption, status: p.status, format: p.format || 'feed', source: p.source || 'app',
    publishAt: new Date(p.publish_at).toISOString(),
    createdAt: new Date(p.created_at).toISOString(),
    finishedAt: p.finished_at ? new Date(p.finished_at).toISOString() : null,
    media: media ? serializeMedia(media) : null,
    targets: targets.map(t => ({
      id: t.id, accountId: t.account_id, platform: t.platform || (t.account_id.startsWith('ig:') ? 'instagram' : 'facebook'),
      accountName: t.platform === 'instagram' && t.username ? `@${t.username}` : (t.name || 'حساب محذوف'),
      status: t.status, permalink: t.permalink, error: t.error, attempts: t.attempts,
    })),
  };
}

export const getPostRow = (id) => db.prepare('SELECT * FROM posts WHERE id=?').get(String(id));

export function validatePostInput(body, { partial = false, existing = null } = {}) {
  const out = {};
  if (!partial || body.format !== undefined) {
    const f = String(body.format ?? 'feed');
    if (!FORMATS.includes(f)) throw new Error('نوع المنشور غير صالح (feed أو story)');
    out.format = f;
  }
  if (!partial || body.caption !== undefined) {
    const caption = String(body.caption ?? '');
    if (caption.length > 2200) throw new Error('الوصف أطول من 2200 حرف (حد إنستغرام)');
    if ((caption.match(/#[^\s#]+/g) || []).length > 30) throw new Error('إنستغرام يسمح بـ 30 وسمًا (هاشتاغ) على الأكثر');
    out.caption = caption;
  }
  if (!partial || body.mediaId !== undefined) {
    const m = db.prepare('SELECT id, file FROM media WHERE id=?').get(String(body.mediaId || ''));
    if (!m || !m.file) throw new Error('أرفق صورة أو فيديو');
    out.mediaId = m.id;
  }
  if (!partial || body.accountIds !== undefined) {
    const ids = Array.isArray(body.accountIds) ? [...new Set(body.accountIds.map(String))] : [];
    if (!ids.length) throw new Error('اختر منصة واحدة على الأقل');
    for (const id of ids) {
      const a = db.prepare('SELECT status FROM accounts WHERE id=?').get(id);
      if (!a) throw new Error(`الحساب ${id} غير مرتبط`);
    }
    out.accountIds = ids;
  }
  if (body.publishNow) out.publishAt = now();
  else if (!partial || body.publishAt !== undefined) {
    const t = Date.parse(body.publishAt);
    if (Number.isNaN(t)) throw new Error('موعد النشر غير صالح');
    if (t < now() - 60_000) throw new Error('موعد النشر في الماضي');
    if (t > now() + 370 * 86400_000) throw new Error('موعد النشر بعيد جدًا (أكثر من سنة)');
    out.publishAt = t;
  }
  // قيود الستوري: فيديو حتى 60 ثانية
  const format = out.format ?? existing?.format ?? 'feed';
  const mediaId = out.mediaId ?? existing?.media_id;
  if (format === 'story' && mediaId) {
    const m = db.prepare('SELECT kind, duration FROM media WHERE id=?').get(mediaId);
    if (m?.kind === 'video' && m.duration && m.duration > STORY_MAX_VIDEO_SECONDS + 0.5) {
      throw new Error(`فيديو الستوري يجب ألا يتجاوز ${STORY_MAX_VIDEO_SECONDS} ثانية (هذا ${Math.round(m.duration)} ثانية)`);
    }
  }
  return out;
}

export function setTargets(postId, accountIds) {
  db.prepare('DELETE FROM post_targets WHERE post_id=?').run(postId);
  const ins = db.prepare(`INSERT INTO post_targets (id, post_id, account_id, status, updated_at) VALUES (?, ?, ?, 'pending', ?)`);
  for (const a of accountIds) ins.run(randomId(10), postId, a, now());
}

export function createPost(v, source = 'app') {
  const id = randomId(12);
  tx(() => {
    db.prepare(`INSERT INTO posts (id, caption, media_id, publish_at, status, format, source, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'scheduled', ?, ?, ?, ?)`).run(id, v.caption, v.mediaId, v.publishAt, v.format || 'feed', source, now(), now());
    setTargets(id, v.accountIds);
  });
  return getPostRow(id);
}

export function updatePost(p, v) {
  tx(() => {
    db.prepare(`UPDATE posts SET caption=COALESCE(?, caption), media_id=COALESCE(?, media_id),
      publish_at=COALESCE(?, publish_at), format=COALESCE(?, format), status='scheduled', finished_at=NULL, notified=0, updated_at=? WHERE id=?`)
      .run(v.caption ?? null, v.mediaId ?? null, v.publishAt ?? null, v.format ?? null, now(), p.id);
    if (v.accountIds) setTargets(p.id, v.accountIds);
    else db.prepare(`UPDATE post_targets SET status='pending', error=NULL, attempts=0, container_id=NULL, next_check_at=0, updated_at=? WHERE post_id=?`).run(now(), p.id);
  });
  return getPostRow(p.id);
}

// يحذف من الجدولة فقط، لا من فيسبوك/إنستغرام
export async function deletePost(p) {
  db.prepare('DELETE FROM posts WHERE id=?').run(p.id);
  const m = p.media_id ? db.prepare('SELECT * FROM media WHERE id=?').get(p.media_id) : null;
  const stillUsed = m && (db.prepare('SELECT 1 FROM posts WHERE media_id=?').get(m.id)
    || db.prepare('SELECT 1 FROM designs WHERE media_id=?').get(m.id));
  if (m && !stillUsed) { await removeMediaFiles(m); db.prepare('DELETE FROM media WHERE id=?').run(m.id); }
}
