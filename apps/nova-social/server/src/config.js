// إعدادات الخادم — كلها من متغيرات البيئة (ملف .env)
import { readFileSync, existsSync } from 'node:fs';

function req(name) {
  const v = process.env[name];
  if (!v) throw new Error(`متغير البيئة ${name} مطلوب`);
  return v;
}

function readP8() {
  const raw = process.env.APNS_KEY_P8 || '';
  if (!raw) return '';
  if (raw.includes('BEGIN PRIVATE KEY')) return raw.replace(/\\n/g, '\n');
  if (existsSync(raw)) return readFileSync(raw, 'utf8');
  // مقبول أيضًا بصيغة base64
  return Buffer.from(raw, 'base64').toString('utf8');
}

export const config = {
  port: Number(process.env.PORT || 8787),
  dataDir: process.env.DATA_DIR || '/data',
  // العنوان العام للخادم (يجب أن يكون HTTPS ويصل إليه خادم Meta)
  publicUrl: req('PUBLIC_URL').replace(/\/+$/, ''),
  // مفتاح الدخول الوحيد للتطبيق (مستخدم واحد)
  adminToken: req('ADMIN_TOKEN'),
  // مفتاح تشفير رموز Meta في قاعدة البيانات: 64 حرفًا hex (32 بايت)
  encryptionKey: req('ENCRYPTION_KEY'),
  meta: {
    appId: req('META_APP_ID'),
    appSecret: req('META_APP_SECRET'),
    // اختياري: معرّف إعداد «Facebook Login for Business» إن طلبه تطبيقك بدل قائمة الصلاحيات
    configId: process.env.META_CONFIG_ID || '',
    graphVersion: process.env.GRAPH_VERSION || 'v24.0',
    graphBase: process.env.GRAPH_BASE || 'https://graph.facebook.com',
    dialogBase: process.env.META_DIALOG_BASE || 'https://www.facebook.com',
    ruploadBase: process.env.META_RUPLOAD_BASE || 'https://rupload.facebook.com',
    scopes: (process.env.META_SCOPES ||
      'pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish')
      .split(',').map(s => s.trim()).filter(Boolean),
  },
  apns: {
    keyId: process.env.APNS_KEY_ID || '',
    teamId: process.env.APNS_TEAM_ID || '',
    bundleId: process.env.APNS_BUNDLE_ID || 'com.haigoune.novasocial',
    keyP8: readP8(),
  },
  appScheme: process.env.APP_SCHEME || 'novasocial',
  retryBaseMs: Number(process.env.RETRY_BASE_MS || 60000),
  igPollMs: Number(process.env.IG_POLL_MS || 20000),
  schedulerIntervalMs: Number(process.env.SCHEDULER_INTERVAL_MS || 15000),
  // مدة الاحتفاظ بملفات الوسائط بعد النشر (أيام)
  mediaRetentionDays: Number(process.env.MEDIA_RETENTION_DAYS || 7),
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB || 1024),
  // كلمة سر موصل Claude (MCP) — إن كانت فارغة يبقى الموصل معطّلًا
  mcpPassword: process.env.MCP_PASSWORD || '',
  // عناوين العودة المسموح بها لتسجيل دخول الموصل (Claude فقط)
  mcpRedirectPrefixes: (process.env.MCP_REDIRECT_PREFIXES ||
    'https://claude.ai/api/mcp/auth_callback,https://claude.com/api/mcp/auth_callback,https://chatgpt.com')
    .split(',').map(s => s.trim()).filter(Boolean),
};

if (config.mcpPassword && config.mcpPassword.length < 16) {
  throw new Error('MCP_PASSWORD قصيرة جدًا — استعمل 16 حرفًا على الأقل');
}

if (!/^[0-9a-fA-F]{64}$/.test(config.encryptionKey)) {
  throw new Error('ENCRYPTION_KEY يجب أن يكون 64 حرفًا hex — أنشئه بـ: openssl rand -hex 32');
}
if (config.adminToken.length < 24) {
  throw new Error('ADMIN_TOKEN قصير جدًا — استعمل 32 حرفًا على الأقل');
}
