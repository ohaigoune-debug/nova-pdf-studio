// صندوق التصاميم: صور يرسلها ChatGPT أو Claude أو تُستورد من Drive، تنتظر المراجعة قبل الجدولة
import { writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { db, now } from './db.js';
import { randomId } from './crypto.js';
import { ingest, serializeMedia, mediaDir, removeMediaFiles } from './media.js';
import { downloadDriveFile } from './fetchmedia.js';

export const DESIGN_STATUSES = ['pending', 'approved', 'rejected', 'used'];
const uploadsDir = () => path.join(config.dataDir, 'uploads');
const MAX_B64_MB = 20;

export function serializeDesign(d) {
  const m = db.prepare('SELECT * FROM media WHERE id=?').get(d.media_id);
  return {
    id: d.id, name: d.name, source: d.source, status: d.status, note: d.note || null,
    createdAt: new Date(d.created_at).toISOString(),
    media: m ? serializeMedia(m) : null,
  };
}

export const getDesign = (id) => db.prepare('SELECT * FROM designs WHERE id=?').get(String(id));

function cleanName(name, fallback) {
  const n = String(name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 120);
  return n || fallback;
}

function insertDesign(media, { name, source, note, driveId }) {
  const id = randomId(9);
  db.prepare(`INSERT INTO designs (id, media_id, name, source, status, note, drive_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)`)
    .run(id, media.id, cleanName(name, media.id), source, note ? String(note).slice(0, 1000) : null, driveId || null, now(), now());
  return getDesign(id);
}

// صورة أو فيديو مرسل بصيغة base64 (من ChatGPT مثلًا)
export async function designFromBase64({ data, filename, mimeType, name, note, source = 'chatgpt' }) {
  let b64 = String(data || '');
  const m = b64.match(/^data:([\w/+.-]+);base64,(.*)$/s);
  if (m) { mimeType = mimeType || m[1]; b64 = m[2]; }
  b64 = b64.replace(/\s+/g, '');
  if (!b64) throw new Error('الصورة فارغة');
  if (b64.length > MAX_B64_MB * 1024 * 1024 * 1.37) throw new Error(`الحجم الأقصى ${MAX_B64_MB}MB`);
  const buf = Buffer.from(b64, 'base64');
  if (buf.length < 200) throw new Error('البيانات ليست صورة صالحة');
  const isPng = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isJpg = buf[0] === 0xff && buf[1] === 0xd8;
  const isWebp = buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP';
  const isMp4 = buf.subarray(4, 8).toString() === 'ftyp';
  if (!isPng && !isJpg && !isWebp && !isMp4) throw new Error('الصيغة غير مدعومة (PNG أو JPEG أو WEBP أو MP4)');
  const mime = isMp4 ? 'video/mp4' : isPng ? 'image/png' : isJpg ? 'image/jpeg' : 'image/webp';
  const tmp = path.join(uploadsDir(), `b64-${randomId(12)}`);
  await writeFile(tmp, buf);
  const media = await ingest(tmp, filename || name || 'design', mime);
  return insertDesign(media, { name: name || filename, source, note });
}

export async function designFromDrive({ url, name, note, source = 'drive', driveId }) {
  const f = await downloadDriveFile(url, uploadsDir());
  const media = await ingest(f.tmp, f.filename, f.mimeType);
  return insertDesign(media, { name: name || f.filename.replace(/\.[a-z0-9]+$/i, ''), source, note, driveId });
}

// قائمة ملفات مجلد Drive عام («أي شخص لديه الرابط») دون مفتاح API
export async function listPublicDriveFolder(folderUrl) {
  const s = String(folderUrl || '');
  const id = (s.match(/folders\/([\w-]{10,})/) || s.match(/[?&]id=([\w-]{10,})/) || s.match(/^([\w-]{20,})$/) || [])[1];
  if (!id) throw new Error('رابط المجلد غير صالح');
  const base = (process.env.DRIVE_FOLDER_BASE || 'https://drive.google.com').replace(/\/+$/, '');
  const res = await fetch(`${base}/embeddedfolderview?id=${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(res.status === 404 ? 'المجلد غير موجود' : `تعذّر فتح المجلد (HTTP ${res.status})`);
  const html = await res.text();
  if (/ServiceLogin|accounts\.google\.com/.test(html) && !/flip-entry/.test(html)) {
    throw new Error('المجلد غير مشارك — اجعله «أي شخص لديه الرابط»');
  }
  const files = [];
  const re = /id="entry-([\w-]{10,})"[\s\S]*?class="flip-entry-title">([^<]*)</g;
  let mm;
  while ((mm = re.exec(html))) {
    const title = mm[2].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
    if (/\/folders\//.test(html.slice(mm.index, mm.index + 600))) continue; // مجلد فرعي
    files.push({ id: mm[1], name: title });
  }
  return files;
}

export async function importDriveFolder(folderUrl, { limit = 30 } = {}) {
  const files = await listPublicDriveFolder(folderUrl);
  const imported = []; const skipped = []; const failed = [];
  for (const f of files) {
    if (!/\.(png|jpe?g|webp|heic|mp4|mov|m4v)$/i.test(f.name)) { skipped.push({ name: f.name, reason: 'ليس صورة أو فيديو' }); continue; }
    if (db.prepare('SELECT 1 FROM designs WHERE drive_id=?').get(f.id)) { skipped.push({ name: f.name, reason: 'مستورد سابقًا' }); continue; }
    if (imported.length >= limit) { skipped.push({ name: f.name, reason: 'تجاوز الحد في هذه الدفعة' }); continue; }
    try {
      const d = await designFromDrive({ url: f.id, name: f.name.replace(/\.[a-z0-9]+$/i, ''), driveId: f.id });
      imported.push(d);
    } catch (e) {
      failed.push({ name: f.name, error: e.message });
    }
  }
  return { found: files.length, imported, skipped, failed };
}

export function listDesigns({ status, limit = 100 } = {}) {
  const where = status && status !== 'all' ? 'WHERE status=?' : '';
  const args = status && status !== 'all' ? [status] : [];
  return db.prepare(`SELECT * FROM designs ${where} ORDER BY created_at DESC LIMIT ?`)
    .all(...args, Math.min(Math.max(Number(limit) || 100, 1), 300));
}

export function reviewDesign(d, { status, note, name }) {
  if (status !== undefined && !DESIGN_STATUSES.includes(status)) throw new Error('حالة غير صالحة');
  db.prepare(`UPDATE designs SET status=COALESCE(?, status), note=COALESCE(?, note), name=COALESCE(?, name), updated_at=? WHERE id=?`)
    .run(status ?? null, note !== undefined ? String(note).slice(0, 1000) : null, name ? cleanName(name, d.name) : null, now(), d.id);
  return getDesign(d.id);
}

export async function deleteDesign(d) {
  db.prepare('DELETE FROM designs WHERE id=?').run(d.id);
  const used = db.prepare(`SELECT 1 FROM posts WHERE media_id=? OR instr(COALESCE(media_ids,''), ?) > 0`).get(d.media_id, `"${d.media_id}"`)
    || db.prepare('SELECT 1 FROM designs WHERE media_id=?').get(d.media_id);
  if (!used) {
    const m = db.prepare('SELECT * FROM media WHERE id=?').get(d.media_id);
    if (m) { await removeMediaFiles(m); db.prepare('DELETE FROM media WHERE id=?').run(m.id); }
  }
}

// صورة للمعاينة (JPEG) يراها Claude داخل المحادثة
export async function designPreview(d) {
  const m = db.prepare('SELECT * FROM media WHERE id=?').get(d.media_id);
  if (!m) throw new Error('الملف غير موجود');
  const file = m.kind === 'image' && m.file ? m.file : m.thumb;
  if (!file) throw new Error('لا توجد معاينة');
  return { data: (await readFile(path.join(mediaDir(), file))).toString('base64'), mimeType: 'image/jpeg', media: m };
}
