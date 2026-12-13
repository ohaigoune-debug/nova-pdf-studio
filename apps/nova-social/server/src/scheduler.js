// محرّك الجدولة: يعمل على الخادم كل بضع ثوانٍ، لذلك يتم النشر حتى والهاتف مغلق
import { db, now, tx } from './db.js';
import { config } from './config.js';
import { decrypt } from './crypto.js';
import * as meta from './meta.js';
import { notify } from './apns.js';
import { mediaPublicUrl, cleanupOldMedia } from './media.js';
import { carouselIds } from './posts.js';

const MAX_ATTEMPTS = 4;
const IG_PROCESS_TIMEOUT = 20 * 60 * 1000; // مهلة معالجة الفيديو في إنستغرام
const SENDING_STALE = 10 * 60 * 1000;

let running = false;
let timer = null;
let lastCleanup = 0;

const log = (...a) => console.log(new Date().toISOString(), '[scheduler]', ...a);

export function startScheduler() {
  // عند إعادة التشغيل: أي هدف بقي "قيد الإرسال" طويلًا يُعاد للانتظار
  db.prepare(`UPDATE post_targets SET status='pending', next_check_at=? WHERE status='sending' AND started_at < ?`)
    .run(now(), now() - SENDING_STALE);
  timer = setInterval(() => tick().catch(e => log('tick error', e)), config.schedulerIntervalMs);
  setTimeout(() => tick().catch(e => log('tick error', e)), 1000);
  log('started, interval', config.schedulerIntervalMs, 'ms');
}

export function stopScheduler() { clearInterval(timer); }

export async function tick() {
  if (running) return;
  running = true;
  try {
    // 1) المنشورات التي حان وقتها
    const due = db.prepare(`SELECT id FROM posts WHERE status='scheduled' AND publish_at <= ?`).all(now());
    for (const p of due) {
      tx(() => {
        db.prepare(`UPDATE posts SET status='publishing', updated_at=? WHERE id=? AND status='scheduled'`).run(now(), p.id);
        db.prepare(`UPDATE post_targets SET status='pending', next_check_at=0, updated_at=? WHERE post_id=? AND status IN ('pending','failed')`).run(now(), p.id);
      });
      log('due', p.id);
    }

    // 2) تنفيذ الأهداف الجاهزة
    const targets = db.prepare(`
      SELECT t.*, p.caption, p.media_id, p.media_ids, p.format FROM post_targets t JOIN posts p ON p.id = t.post_id
      WHERE p.status='publishing' AND t.status IN ('pending','processing') AND t.next_check_at <= ?
      ORDER BY p.publish_at LIMIT 20`).all(now());
    await Promise.all(targets.map(t => step(t).catch(e => log('step error', t.id, e))));

    // 3) إنهاء المنشورات المكتملة وإرسال الإشعار
    finalizePosts();

    if (now() - lastCleanup > 6 * 3600 * 1000) { lastCleanup = now(); cleanupOldMedia(); }
  } finally {
    running = false;
  }
}

function setTarget(id, fields) {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE post_targets SET ${keys.map(k => `${k}=?`).join(', ')}, updated_at=? WHERE id=?`)
    .run(...keys.map(k => fields[k]), now(), id);
}

async function step(t) {
  const account = db.prepare('SELECT * FROM accounts WHERE id=?').get(t.account_id);
  if (!account) return setTarget(t.id, { status: 'failed', error: 'الحساب لم يعد مرتبطًا' });
  const media = t.media_id ? db.prepare('SELECT * FROM media WHERE id=?').get(t.media_id) : null;
  if (!media) return setTarget(t.id, { status: 'failed', error: 'لا توجد وسائط مرفقة' });
  if (!media.file) return setTarget(t.id, { status: 'failed', error: 'حُذف الملف من الخادم بعد انتهاء مدة الاحتفاظ — ارفعه من جديد' });

  // كاروسيل: كل الصور يجب أن تبقى على الخادم حتى النشر
  const itemIds = carouselIds(t);
  let imageUrls = null;
  if (itemIds) {
    const items = itemIds.map(id => db.prepare('SELECT * FROM media WHERE id=?').get(id));
    if (items.some(m => !m || !m.file)) return setTarget(t.id, { status: 'failed', error: 'صورة من صور الكاروسيل حُذفت من الخادم — ارفعها من جديد' });
    imageUrls = items.map(m => mediaPublicUrl(m.file));
  }

  const token = decrypt(account.token_enc);
  const mediaUrl = mediaPublicUrl(media.file);
  const caption = t.caption || '';
  const format = t.format || 'feed';

  try {
    if (account.platform === 'facebook') {
      setTarget(t.id, { status: 'sending', started_at: now(), attempts: t.attempts + 1 });
      const isVideo = media.kind === 'video';
      let remoteId;
      if (format === 'story') {
        ({ remoteId } = isVideo
          ? await meta.fbPublishVideoStory({ pageId: account.remote_id, token, videoUrl: mediaUrl })
          : await meta.fbPublishPhotoStory({ pageId: account.remote_id, token, imageUrl: mediaUrl }));
      } else if (imageUrls) {
        ({ remoteId } = await meta.fbPublishCarousel({ pageId: account.remote_id, token, imageUrls, caption }));
      } else {
        ({ remoteId } = isVideo
          ? await meta.fbPublishVideo({ pageId: account.remote_id, token, videoUrl: mediaUrl, caption })
          : await meta.fbPublishPhoto({ pageId: account.remote_id, token, imageUrl: mediaUrl, caption }));
      }
      const permalink = format === 'story' ? null : await meta.fbPermalink({ remoteId, token, isVideo });
      setTarget(t.id, { status: 'published', remote_id: remoteId, permalink, error: null });
      log('fb published', t.id, remoteId);
      return;
    }

    // إنستغرام
    if (t.status === 'pending') {
      setTarget(t.id, { status: 'sending', started_at: now(), attempts: t.attempts + 1 });
      const containerId = imageUrls
        ? await meta.igCreateCarouselContainer({ igId: account.remote_id, token, imageUrls, caption })
        : await meta.igCreateContainer({ igId: account.remote_id, token, kind: media.kind, mediaUrl, caption, format });
      setTarget(t.id, {
        status: 'processing', container_id: containerId,
        started_at: now(), next_check_at: now() + (media.kind === 'video' ? config.igPollMs : Math.min(3000, config.igPollMs)),
      });
      log('ig container', t.id, containerId);
      return;
    }

    // processing: التحقق من حالة الحاوية
    const st = await meta.igContainerStatus({ containerId: t.container_id, token });
    if (st.code === 'FINISHED') {
      const mediaId = await meta.igPublish({ igId: account.remote_id, token, containerId: t.container_id });
      const permalink = await meta.igPermalink({ mediaId, token });
      setTarget(t.id, { status: 'published', remote_id: mediaId, permalink, error: null });
      log('ig published', t.id, mediaId);
    } else if (st.code === 'PUBLISHED') {
      setTarget(t.id, { status: 'published', error: null });
    } else if (st.code === 'ERROR' || st.code === 'EXPIRED') {
      fail(t, `رفض إنستغرام الملف: ${st.detail || st.code}`, false);
    } else if (now() - (t.started_at || now()) > IG_PROCESS_TIMEOUT) {
      fail(t, 'انتهت مهلة معالجة الفيديو في إنستغرام', false);
    } else {
      setTarget(t.id, { next_check_at: now() + config.igPollMs });
    }
  } catch (err) {
    log('error', t.id, err.message);
    if (err.authError) {
      db.prepare(`UPDATE accounts SET status='needs_reconnect', updated_at=? WHERE id=?`).run(now(), account.id);
    }
    fail(t, err.message, err.transient);
  }
}

function fail(t, message, transient) {
  const attempts = db.prepare('SELECT attempts FROM post_targets WHERE id=?').get(t.id).attempts;
  if (transient && attempts < MAX_ATTEMPTS) {
    const delay = Math.min(config.retryBaseMs * 2 ** (attempts - 1), 15 * 60_000); // 1، 2، 4 دقائق…
    setTarget(t.id, { status: 'pending', container_id: null, error: `${message} — إعادة المحاولة تلقائيًا`, next_check_at: now() + delay });
  } else {
    setTarget(t.id, { status: 'failed', error: message });
  }
}

function finalizePosts() {
  const posts = db.prepare(`SELECT id, caption FROM posts WHERE status='publishing'`).all();
  for (const p of posts) {
    const ts = db.prepare('SELECT status FROM post_targets WHERE post_id=?').all(p.id);
    if (ts.some(x => !['published', 'failed'].includes(x.status))) continue;
    const ok = ts.filter(x => x.status === 'published').length;
    const status = ok === ts.length ? 'published' : ok === 0 ? 'failed' : 'partial';
    db.prepare(`UPDATE posts SET status=?, finished_at=?, updated_at=? WHERE id=?`).run(status, now(), now(), p.id);
    log('post', p.id, status);
    sendResultNotification(p.id, status, p.caption).catch(e => log('notify error', e));
  }
}

const accountLabel = (a) => a.platform === 'facebook' ? `فيسبوك (${a.name})` : `إنستغرام (@${a.username || a.name})`;

async function sendResultNotification(postId, status, caption) {
  const rows = db.prepare(`SELECT t.status, t.error, a.platform, a.name, a.username FROM post_targets t
    LEFT JOIN accounts a ON a.id = t.account_id WHERE t.post_id=?`).all(postId);
  const snippet = (caption || '').replace(/\s+/g, ' ').slice(0, 60);
  let title; let body;
  if (status === 'published') {
    title = '✅ تم النشر بنجاح';
    body = `${rows.map(accountLabel).join(' و')}${snippet ? ` — «${snippet}»` : ''}`;
  } else {
    title = status === 'failed' ? '❌ فشل النشر' : '⚠️ نُشر جزئيًا';
    const failed = rows.filter(r => r.status === 'failed');
    body = failed.map(r => `${accountLabel(r)}: ${(r.error || '').slice(0, 90)}`).join('\n');
  }
  await notify({ title, body, postId });
  db.prepare('UPDATE posts SET notified=1 WHERE id=?').run(postId);
}
