// التعامل مع Meta Graph API الرسمية (فيسبوك + إنستغرام)
import { config } from './config.js';
import { appSecretProof } from './crypto.js';

const base = () => `${config.meta.graphBase}/${config.meta.graphVersion}`;

export class MetaError extends Error {
  constructor(message, { code, subcode, status, transient, authError } = {}) {
    super(message);
    this.code = code; this.subcode = subcode; this.status = status;
    this.transient = !!transient; this.authError = !!authError;
  }
}

// رموز الأخطاء المؤقتة التي تستحق إعادة المحاولة
const TRANSIENT_CODES = new Set([1, 2, 4, 17, 32, 341, 368, 613, 9004, 2207001, 2207003, 2207020]);

function toMetaError(status, body) {
  const e = body?.error || {};
  const code = Number(e.code);
  const subcode = Number(e.error_subcode);
  const msg = e.error_user_msg || e.message || `HTTP ${status}`;
  const authError = code === 190 || code === 102 || (code === 10 && /permission/i.test(msg));
  const transient = status >= 500 || TRANSIENT_CODES.has(code) || TRANSIENT_CODES.has(subcode) || !!e.is_transient;
  return new MetaError(`[${code || status}${subcode ? '/' + subcode : ''}] ${msg}`, {
    code, subcode, status, transient: transient && !authError, authError,
  });
}

export async function graph(method, pathname, params = {}, token) {
  const url = new URL(pathname.startsWith('http') ? pathname : `${base()}/${pathname.replace(/^\//, '')}`);
  const body = new URLSearchParams();
  const all = { ...params };
  if (token) { all.access_token = token; all.appsecret_proof = appSecretProof(token); }
  for (const [k, v] of Object.entries(all)) {
    if (v === undefined || v === null) continue;
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (method === 'GET' || method === 'DELETE') url.searchParams.set(k, s); else body.set(k, s);
  }
  let res;
  try {
    res = await fetch(url, {
      method,
      body: method === 'GET' || method === 'DELETE' ? undefined : body,
      signal: AbortSignal.timeout(120_000),
    });
  } catch (err) {
    throw new MetaError(`تعذّر الاتصال بـ Meta: ${err.message}`, { transient: true });
  }
  let json = null;
  try { json = await res.json(); } catch { /* فارغ */ }
  if (!res.ok || json?.error) throw toMetaError(res.status, json);
  return json;
}

// ———————————— تسجيل الدخول وربط الحسابات ————————————

export function loginDialogUrl(state) {
  const u = new URL(`${config.meta.dialogBase}/${config.meta.graphVersion}/dialog/oauth`);
  u.searchParams.set('client_id', config.meta.appId);
  u.searchParams.set('redirect_uri', redirectUri());
  u.searchParams.set('state', state);
  u.searchParams.set('response_type', 'code');
  if (config.meta.configId) {
    u.searchParams.set('config_id', config.meta.configId);
    u.searchParams.set('override_default_response_type', 'true');
  } else {
    u.searchParams.set('auth_type', 'rerequest');
    u.searchParams.set('scope', config.meta.scopes.join(','));
  }
  return u.toString();
}

export const redirectUri = () => `${config.publicUrl}/auth/meta/callback`;

export async function exchangeCode(code) {
  const short = await graph('GET', 'oauth/access_token', {
    client_id: config.meta.appId, client_secret: config.meta.appSecret,
    redirect_uri: redirectUri(), code,
  });
  const long = await graph('GET', 'oauth/access_token', {
    grant_type: 'fb_exchange_token', client_id: config.meta.appId,
    client_secret: config.meta.appSecret, fb_exchange_token: short.access_token,
  });
  return { token: long.access_token, expiresIn: long.expires_in || 60 * 24 * 3600 };
}

// رموز الصفحات المستخرجة من رمز مستخدم طويل الأمد لا تنتهي صلاحيتها
export async function fetchPagesWithInstagram(userToken) {
  const me = await graph('GET', 'me', { fields: 'id,name' }, userToken);
  const pages = [];
  let next = null;
  let page = await graph('GET', 'me/accounts', {
    fields: 'id,name,access_token,tasks,picture{url},instagram_business_account{id,username,name,profile_picture_url}',
    limit: 100,
  }, userToken);
  for (;;) {
    pages.push(...(page.data || []));
    next = page.paging?.next;
    if (!next) break;
    page = await graph('GET', next, {}, null);
  }
  return { me, pages };
}

export async function debugToken(token) {
  return graph('GET', 'debug_token', {
    input_token: token, access_token: `${config.meta.appId}|${config.meta.appSecret}`,
  });
}

// ———————————— النشر على فيسبوك ————————————

export async function fbPublishPhoto({ pageId, token, imageUrl, caption }) {
  const r = await graph('POST', `${pageId}/photos`, { url: imageUrl, message: caption, published: true }, token);
  return { remoteId: r.post_id || r.id };
}

export async function fbPublishVideo({ pageId, token, videoUrl, caption }) {
  const r = await graph('POST', `${pageId}/videos`, { file_url: videoUrl, description: caption, published: true }, token);
  return { remoteId: r.id };
}

// ستوري صفحة فيسبوك (صورة): رفع الصورة غير منشورة ثم نشرها كستوري
export async function fbPublishPhotoStory({ pageId, token, imageUrl }) {
  const photo = await graph('POST', `${pageId}/photos`, { url: imageUrl, published: false }, token);
  const r = await graph('POST', `${pageId}/photo_stories`, { photo_id: photo.id }, token);
  return { remoteId: r.post_id || r.id || photo.id };
}

// ستوري صفحة فيسبوك (فيديو): بدء الجلسة ← رفع من رابط ← إنهاء
export async function fbPublishVideoStory({ pageId, token, videoUrl }) {
  const start = await graph('POST', `${pageId}/video_stories`, { upload_phase: 'start' }, token);
  const uploadUrl = start.upload_url || `${config.meta.ruploadBase}/video-upload/${config.meta.graphVersion}/${start.video_id}`;
  let res;
  try {
    res = await fetch(uploadUrl, {
      method: 'POST',
      headers: { Authorization: `OAuth ${token}`, file_url: videoUrl },
      signal: AbortSignal.timeout(300_000),
    });
  } catch (err) {
    throw new MetaError(`تعذّر رفع فيديو الستوري: ${err.message}`, { transient: true });
  }
  let json = null;
  try { json = await res.json(); } catch { /* فارغ */ }
  if (!res.ok || json?.error || json?.success === false) throw toMetaError(res.status, json || { error: { message: 'فشل رفع فيديو الستوري' } });
  const fin = await graph('POST', `${pageId}/video_stories`, { upload_phase: 'finish', video_id: start.video_id }, token);
  return { remoteId: fin.post_id || start.video_id };
}

// منشور صفحة فيسبوك بعدة صور: رفع كل صورة غير منشورة ثم منشور واحد يجمعها بالترتيب
export async function fbPublishCarousel({ pageId, token, imageUrls, caption }) {
  const ids = [];
  for (const url of imageUrls) {
    const ph = await graph('POST', `${pageId}/photos`, { url, published: false }, token);
    ids.push(ph.id);
  }
  const r = await graph('POST', `${pageId}/feed`, { message: caption, attached_media: ids.map(id => ({ media_fbid: id })) }, token);
  return { remoteId: r.id };
}

export async function fbPermalink({ remoteId, token, isVideo }) {
  if (isVideo) return `https://www.facebook.com/${remoteId}`;
  try {
    const r = await graph('GET', remoteId, { fields: 'permalink_url' }, token);
    return r.permalink_url || null;
  } catch { return null; }
}

// ———————————— النشر على إنستغرام (حاوية ← معالجة ← نشر) ————————————

export async function igCreateContainer({ igId, token, kind, mediaUrl, caption, format = 'feed' }) {
  let params;
  if (format === 'story') {
    // الستوري في إنستغرام لا تقبل وصفًا
    params = kind === 'video'
      ? { media_type: 'STORIES', video_url: mediaUrl }
      : { media_type: 'STORIES', image_url: mediaUrl };
  } else {
    params = kind === 'video'
      ? { media_type: 'REELS', video_url: mediaUrl, caption, share_to_feed: true }
      : { image_url: mediaUrl, caption };
  }
  const r = await graph('POST', `${igId}/media`, params, token);
  return r.id;
}

// كاروسيل إنستغرام: حاوية لكل صورة (is_carousel_item) ثم حاوية أم من نوع CAROUSEL
export async function igCreateCarouselContainer({ igId, token, imageUrls, caption }) {
  const children = [];
  for (const url of imageUrls) {
    const c = await graph('POST', `${igId}/media`, { image_url: url, is_carousel_item: true }, token);
    children.push(c.id);
  }
  const r = await graph('POST', `${igId}/media`, { media_type: 'CAROUSEL', children: children.join(','), caption }, token);
  return r.id;
}

export async function igContainerStatus({ containerId, token }) {
  const r = await graph('GET', containerId, { fields: 'status_code,status' }, token);
  return { code: r.status_code, detail: r.status };
}

export async function igPublish({ igId, token, containerId }) {
  const r = await graph('POST', `${igId}/media_publish`, { creation_id: containerId }, token);
  return r.id;
}

export async function igPermalink({ mediaId, token }) {
  try {
    const r = await graph('GET', mediaId, { fields: 'permalink' }, token);
    return r.permalink || null;
  } catch { return null; }
}

export async function igPublishingLimit({ igId, token }) {
  try {
    const r = await graph('GET', `${igId}/content_publishing_limit`, { fields: 'quota_usage,config' }, token);
    return r.data?.[0] || null;
  } catch { return null; }
}
