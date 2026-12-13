// حفظ الوسائط وتجهيزها (JPEG للصور، MP4/H.264 للفيديو) وتقديمها بروابط عامة غير قابلة للتخمين
import { spawn } from 'node:child_process';
import { rename, unlink, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { db, now } from './db.js';
import { randomId } from './crypto.js';

export const mediaDir = () => path.join(config.dataDir, 'media');
export const mediaPublicUrl = (file) => `${config.publicUrl}/m/${file}`;

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve(out) : reject(new Error(err.slice(-500) || `${cmd} exited ${code}`)));
  });
}

async function probe(file) {
  const out = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file]);
  const j = JSON.parse(out);
  const v = j.streams.find(s => s.codec_type === 'video');
  const a = j.streams.find(s => s.codec_type === 'audio');
  return {
    vcodec: v?.codec_name, acodec: a?.codec_name, width: v?.width, height: v?.height,
    duration: Number(j.format?.duration) || null, format: j.format?.format_name || '',
    rotation: Number(v?.side_data_list?.find(s => s.rotation !== undefined)?.rotation || v?.tags?.rotate || 0),
  };
}

// يستقبل ملفًا مؤقتًا من multer ويحوّله إلى صيغة يقبلها فيسبوك وإنستغرام
export async function ingest(tmpPath, originalName, mimetype) {
  const id = randomId(12);
  const secret = randomId(24);
  const isVideo = (mimetype || '').startsWith('video/') || /\.(mov|mp4|m4v)$/i.test(originalName || '');
  const dir = mediaDir();
  try {
    if (!isVideo) {
      // إنستغرام يقبل JPEG فقط — نحوّل أي صورة (HEIC/PNG…) إلى JPEG بعرض أقصاه 1440
      const file = `${secret}.jpg`;
      const out = path.join(dir, file);
      const info = await probe(tmpPath);
      if (info.vcodec === 'mjpeg' && (info.width || 0) <= 1440 && /jpe?g/i.test(mimetype || originalName || '')) {
        await rename(tmpPath, out);
      } else {
        await run('ffmpeg', ['-y', '-v', 'error', '-i', tmpPath, '-vf', "scale='min(1440,iw)':-2", '-q:v', '2', out]);
      }
      const thumb = `${secret}_t.jpg`;
      await run('ffmpeg', ['-y', '-v', 'error', '-i', out, '-vf', "scale='min(600,iw)':-2", '-q:v', '4', path.join(dir, thumb)]);
      const p = await probe(out);
      const st = await stat(out);
      db.prepare(`INSERT INTO media (id, kind, file, thumb, mime, size, width, height, duration, created_at)
        VALUES (?, 'image', ?, ?, 'image/jpeg', ?, ?, ?, NULL, ?)`).run(id, file, thumb, st.size, p.width, p.height, now());
      return getMedia(id);
    }

    const info = await probe(tmpPath);
    if (!info.vcodec) throw new Error('الملف لا يحتوي على فيديو صالح');
    const file = `${secret}.mp4`;
    const out = path.join(dir, file);
    const compatible = info.vcodec === 'h264' && (!info.acodec || info.acodec === 'aac')
      && /mp4|mov/.test(info.format) && Math.max(info.width, info.height) <= 1920;
    if (compatible) {
      // نقل الـ moov إلى بداية الملف (مطلوب لإنستغرام) دون إعادة ترميز
      await run('ffmpeg', ['-y', '-v', 'error', '-i', tmpPath, '-c', 'copy', '-movflags', '+faststart', out]);
    } else {
      await run('ffmpeg', ['-y', '-v', 'error', '-i', tmpPath,
        '-vf', "scale='if(gt(iw,ih),min(1920,iw),-2)':'if(gt(iw,ih),-2,min(1920,ih))',fps=30",
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-movflags', '+faststart', out]);
    }
    const thumb = `${secret}_t.jpg`;
    await run('ffmpeg', ['-y', '-v', 'error', '-ss', '0.5', '-i', out, '-frames:v', '1', '-vf', "scale='min(720,iw)':-2", '-q:v', '4', path.join(dir, thumb)])
      .catch(() => run('ffmpeg', ['-y', '-v', 'error', '-i', out, '-frames:v', '1', '-q:v', '4', path.join(dir, thumb)]));
    const p = await probe(out);
    const st = await stat(out);
    db.prepare(`INSERT INTO media (id, kind, file, thumb, mime, size, width, height, duration, created_at)
      VALUES (?, 'video', ?, ?, 'video/mp4', ?, ?, ?, ?, ?)`).run(id, file, thumb, st.size, p.width, p.height, p.duration, now());
    return getMedia(id);
  } finally {
    if (existsSync(tmpPath)) await unlink(tmpPath).catch(() => {});
  }
}

export function getMedia(id) {
  const m = db.prepare('SELECT * FROM media WHERE id=?').get(id);
  return m ? serializeMedia(m) : null;
}

export function serializeMedia(m) {
  return {
    id: m.id, kind: m.kind, url: m.file ? mediaPublicUrl(m.file) : null,
    thumbnailUrl: m.thumb ? mediaPublicUrl(m.thumb) : null,
    width: m.width, height: m.height, duration: m.duration, size: m.size,
  };
}

async function removeMediaFiles(m) {
  for (const f of [m.file, m.thumb]) {
    if (f) await unlink(path.join(mediaDir(), f)).catch(() => {});
  }
}

// حذف ملفات المنشورات المنتهية بعد مدة الاحتفاظ، والملفات اليتيمة بعد يوم
export async function cleanupOldMedia() {
  const cutoff = now() - config.mediaRetentionDays * 86400_000;
  // نفس الملف قد يُستعمل في أكثر من منشور (ريل + ستوري): لا يُحذف ما دام منشور آخر ينتظره
  const uses = (alias) => `(${alias}.media_id = m.id OR instr(COALESCE(${alias}.media_ids,''), '"' || m.id || '"') > 0)`;
  const done = db.prepare(`SELECT DISTINCT m.* FROM media m JOIN posts p ON ${uses('p')}
    WHERE p.status IN ('published','failed','partial') AND p.finished_at < ? AND m.file != ''
    AND NOT EXISTS (SELECT 1 FROM posts q WHERE ${uses('q')} AND q.status IN ('scheduled','publishing'))`).all(cutoff);
  // وسائط بلا منشور: تُحذف بعد 3 أيام، إلا إن كانت تصميمًا في الصندوق ينتظر المراجعة أو معتمدًا (يُحتفظ به 60 يومًا)
  const orphans = db.prepare(`SELECT m.* FROM media m
    WHERE NOT EXISTS (SELECT 1 FROM posts p WHERE ${uses('p')})
    AND m.created_at < ?
    AND NOT EXISTS (SELECT 1 FROM designs d WHERE d.media_id = m.id AND (d.status IN ('pending','approved') OR d.updated_at > ?))`)
    .all(now() - 3 * 86400_000, now() - 3 * 86400_000);
  const staleDesigns = db.prepare(`SELECT id FROM designs WHERE status IN ('pending','approved') AND created_at < ?`).all(now() - 60 * 86400_000);
  for (const d of staleDesigns) db.prepare(`UPDATE designs SET status='rejected', note=COALESCE(note,'') || ' (انتهت مدة الاحتفاظ)', updated_at=? WHERE id=?`).run(now() - 4 * 86400_000, d.id);
  for (const m of done) {
    // نُبقي الصورة المصغّرة لعرضها في السجل
    await unlink(path.join(mediaDir(), m.file)).catch(() => {});
    db.prepare(`UPDATE media SET file='' WHERE id=?`).run(m.id);
  }
  for (const m of orphans) {
    await removeMediaFiles(m);
    db.prepare('DELETE FROM designs WHERE media_id=?').run(m.id);
    db.prepare('DELETE FROM media WHERE id=?').run(m.id);
  }
}

export { removeMediaFiles };
