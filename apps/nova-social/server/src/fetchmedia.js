// تنزيل ملف من Google Drive (رابط مشاركة «أي شخص لديه الرابط») إلى الخادم ثم تجهيزه
// للأمان: لا يُسمح إلا بنطاقات Google Drive (لا يمكن استعمال الخادم لجلب عناوين داخلية)
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from './config.js';
import { randomId } from './crypto.js';
import { ingest } from './media.js';

const DEFAULT_HOSTS = ['drive.google.com', 'docs.google.com', 'drive.usercontent.google.com', '.googleusercontent.com'];
const allowedHosts = () => (process.env.MEDIA_FETCH_HOSTS || DEFAULT_HOSTS.join(',')).split(',').map(s => s.trim()).filter(Boolean);
const downloadBase = () => (process.env.DRIVE_DOWNLOAD_BASE || 'https://drive.usercontent.google.com').replace(/\/+$/, '');

const matchHost = (u, list) => {
  const h = u.hostname.toLowerCase();
  return list.some(a => a.startsWith('.') ? h.endsWith(a) : h === a);
};
// نطاقات التنزيل الفعلي (قابلة للتعديل في الاختبارات فقط)
const hostAllowed = (u) => matchHost(u, allowedHosts());

// يستخرج معرّف الملف من أشكال روابط Drive المعروفة
export function driveFileId(input) {
  const s = String(input || '').trim();
  if (/^[\w-]{20,}$/.test(s)) return s;
  let u;
  try { u = new URL(s); } catch { throw new Error('الرابط غير صالح'); }
  // الرابط نفسه لا يُفتح؛ نستخرج منه المعرّف فقط
  if (u.protocol !== 'https:' || !matchHost(u, DEFAULT_HOSTS)) throw new Error('يُقبل فقط رابط ملف من Google Drive');
  if (/\/folders\//.test(u.pathname)) throw new Error('هذا رابط مجلد — أرسل رابط الملف نفسه');
  const m = u.pathname.match(/\/(?:file\/d|d)\/([\w-]{10,})/);
  if (m) return m[1];
  const id = u.searchParams.get('id');
  if (id && /^[\w-]{10,}$/.test(id)) return id;
  throw new Error('لم أتعرّف على معرّف الملف في رابط Drive');
}

function filenameFrom(cd) {
  if (!cd) return '';
  const star = cd.match(/filename\*=UTF-8''([^;]+)/i);
  if (star) { try { return decodeURIComponent(star[1]); } catch { /* */ } }
  const plain = cd.match(/filename="?([^";]+)"?/i);
  return plain ? plain[1] : '';
}

export async function downloadDriveFile(urlOrId, workDir) {
  const id = driveFileId(urlOrId);
  let url = new URL(`${downloadBase()}/download?id=${encodeURIComponent(id)}&export=download&confirm=t`);
  let res;
  for (let hop = 0; hop < 6; hop++) {
    if (!hostAllowed(url)) throw new Error('حوّل Drive التنزيل إلى نطاق غير مسموح');
    res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15 * 60_000) });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location'), url);
      await res.body?.cancel();
      continue;
    }
    break;
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(res.status === 404 ? 'الملف غير موجود على Drive' : `تعذّر التنزيل من Drive (HTTP ${res.status})`);
  }
  const type = (res.headers.get('content-type') || '').toLowerCase();
  if (type.startsWith('text/html')) {
    await res.body?.cancel();
    throw new Error('الملف غير مشارك — في Drive اجعله «أي شخص لديه الرابط» ثم أعد المحاولة');
  }
  const len = Number(res.headers.get('content-length') || 0);
  const max = config.maxUploadMb * 1024 * 1024;
  if (len > max) { await res.body?.cancel(); throw new Error(`الملف أكبر من ${config.maxUploadMb}MB`); }

  const tmp = path.join(workDir, `drive-${randomId(12)}`);
  let size = 0;
  const limiter = new TransformStream({
    transform(chunk, ctrl) {
      size += chunk.byteLength;
      if (size > max) ctrl.error(new Error(`الملف أكبر من ${config.maxUploadMb}MB`));
      else ctrl.enqueue(chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body.pipeThrough(limiter)), createWriteStream(tmp));
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
  return { tmp, filename: filenameFrom(res.headers.get('content-disposition')) || id, mimeType: type.split(';')[0] };
}

// مهام التنزيل والتجهيز (قد تستغرق دقائق للفيديو الكبير)
const jobs = new Map();

export function startDriveJob(urlOrId, workDir) {
  driveFileId(urlOrId); // تحقق مبكّر من الرابط
  const id = randomId(10);
  const job = { id, status: 'processing', media: null, error: null, startedAt: Date.now() };
  job.promise = (async () => {
    try {
      const f = await downloadDriveFile(urlOrId, workDir);
      job.media = await ingest(f.tmp, f.filename, f.mimeType);
      job.status = 'ready';
    } catch (e) {
      job.status = 'failed';
      job.error = String(e.message || e).slice(0, 300);
    }
  })();
  jobs.set(id, job);
  for (const [k, j] of jobs) if (Date.now() - j.startedAt > 24 * 3600_000) jobs.delete(k);
  return job;
}

export const getDriveJob = (id) => jobs.get(String(id));
