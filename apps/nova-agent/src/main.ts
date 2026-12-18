/**
 * نقطة الإقلاع: npm start (بعد npm run build) أو داخل حاوية Docker.
 * الإعدادات من البيئة فقط (انظر .env.example). لا أسرار في الشيفرة.
 */
import { createAdminApi, platformHealth } from './admin/api.js'
import { ADMIN_PAGE } from './admin/web.js'
import { DbLedger } from './ai/ledger.js'
import { createDb } from './db/index.js'
import { createHttpServer } from './http.js'
import { dbCallLogger, makeBackend } from './mcp/backend.js'
import { createMcp } from './mcp/server.js'
import { platformClient } from './platform/client.js'
import { CircuitBreaker } from './router/router.js'
import { runOnce } from './worker.js'
import { configureApns } from './notify/apns.js'
import { sendPending } from './meta/sender.js'
import { makePostLookup } from './meta/posts.js'
import { keyFromEnv } from './meta/tokens.js'
import { handleUpdate, sendBroadcastBatch } from './telegram/bot.js'
import { pullPlatformInbox } from './platform/inbox.js'
import { platformClient as teacherClient } from './teacher/client.js'
import { loadSettings as loadTeacherSettings } from './teacher/settings.js'
import { syncOnce as teacherSync } from './teacher/sync.js'
import { seedCurated } from './kb/curated.js'
import { CURATED_SEED } from './kb/curated-seed.js'

const env = (k: string, d = '') => process.env[k] ?? d

async function main() {
  const db = await createDb(env('DATABASE_URL', 'pglite://./data/nova-agent'))
  // قاعدة المعرفة المعتمدة: تُزرع المداخل الناقصة فقط (لا تمسّ تعديلات المالك)
  const seeded = await seedCurated(db, CURATED_SEED).catch((e) => (console.error('curated seed failed', e), 0))
  if (seeded) console.log(`curated kb: ${seeded} new entries`)
  const platform = platformClient({ baseUrl: env('PLATFORM_BASE_URL', 'https://madrasadz.com'), serviceKey: env('PLATFORM_SERVICE_KEY') })
  const metaKey = keyFromEnv(env('TOKEN_ENCRYPTION_KEY'))
  const backend = makeBackend(db, platform, { postInfo: makePostLookup({ db, key: metaKey, graphVersion: env('META_GRAPH_VERSION', 'v23.0') }) })
  const logger = dbCallLogger(db)
  const ownerPassword = env('ADMIN_PASSWORD') || env('MCP_OWNER_PASSWORD')
  configureApns(db, { keyId: env('APNS_KEY_ID'), teamId: env('APNS_TEAM_ID'), keyP8: env('APNS_KEY_P8_BASE64') ? Buffer.from(env('APNS_KEY_P8_BASE64'), 'base64').toString('utf8') : '', bundleId: env('APNS_BUNDLE_ID', 'com.haigoune.novaagent') })

  // المحركات: المفاتيح من البيئة فقط؛ وجود مفتاح لا يفعّل المحرك (يلزم اعتماد المدير)
  const KEYS: Record<string, string> = { 'claude-api': env('ANTHROPIC_API_KEY'), openai: env('OPENAI_API_KEY'), gemini: env('GEMINI_API_KEY'), deepseek: env('DEEPSEEK_API_KEY') }
  const keyFor = (id: string) => KEYS[id] || undefined
  const ledger = new DbLedger(db)
  const breakers = new Map<string, CircuitBreaker>()

  // «أستاذ نوفا الذكي»: بوابة الأستاذ في المنصة (/api/v1/teacher) بمفتاح مستقل؛ بلا مفتاح يبقى التبويب مطفأ
  const teacherKey = env('TEACHER_SERVICE_KEY')
  const teacher = teacherKey ? { db, platform: teacherClient({ baseUrl: env('TEACHER_PLATFORM_BASE_URL', env('PLATFORM_BASE_URL', 'https://madrasadz.com')), serviceKey: teacherKey }) } : null
  const mcp = createMcp(db, backend, logger, { publicUrl: env('PUBLIC_URL', 'https://agent.madrasadz.com').replace(/\/+$/, ''), ownerPassword: env('MCP_OWNER_PASSWORD'), teacher })
  // بوت تليغرام (اختياري): بلا رمز البوت لا مسار ولا إرسال
  const tgToken = env('TELEGRAM_BOT_TOKEN')
  const tgDeps = tgToken ? { db, platform, token: tgToken } : null
  const admin = createAdminApi({ db, platform, ownerPassword, engine: { ledger, keyFor, breakers }, telegram: Boolean(tgDeps), teacher })
  const server = createHttpServer({
    db,
    mcp,
    admin,
    adminPage: ADMIN_PAGE,
    platformHealth: () => platformHealth(platform),
    meta: { appId: env('META_APP_ID'), appSecret: env('META_APP_SECRET'), verifyToken: env('META_VERIFY_TOKEN') },
    telegram: tgDeps ? { secret: env('TELEGRAM_WEBHOOK_SECRET'), onUpdate: (u) => handleUpdate(tgDeps, u) } : undefined
  })

  // العامل: يلتقط المهام كل ثانية (نسخة واحدة؛ SKIP LOCKED يسمح بأكثر لاحقًا)
  const workerDeps = { db, platform, engine: { ledger, backend, logger, keyFor, breakers } }
  let busy = false
  const tick = setInterval(async () => {
    if (busy) return
    busy = true
    try {
      while (await runOnce(workerDeps)) {}
    } catch (e) {
      console.error('[worker]', (e as Error).message)
    } finally {
      busy = false
    }
  }, 1000)

  // المرسل: صندوق الصادر ⇒ Meta Graph API (كل ثانيتين)
  const senderDeps = { db, platform, key: metaKey, graphVersion: env('META_GRAPH_VERSION', 'v23.0') }
  if (!senderDeps.key) console.warn('[sender] TOKEN_ENCRYPTION_KEY غير مضبوط: الردود تبقى في الصادر ولا تُرسل')
  let sending = false
  const sendTick = setInterval(async () => {
    if (sending) return
    sending = true
    try {
      const r = await sendPending(senderDeps)
      if (r.sent || r.failed) console.log(`[sender] sent=${r.sent} failed=${r.failed} retry=${r.retried}`)
    } catch (e) {
      console.error('[sender]', (e as Error).message)
    } finally {
      sending = false
    }
  }, 2000)

  // تبويب «المنصة»: شكاوى المنصة ومكالمات مركز الاتصال، سحب كل دقيقة (يتوقف بصمت إن لم تفعّله المنصة)
  let inboxBusy = false
  let inboxWarned = false
  const inboxTick = env('PLATFORM_INBOX', 'on') === 'off'
    ? null
    : setInterval(async () => {
        if (inboxBusy) return
        inboxBusy = true
        try {
          const r = await pullPlatformInbox(db, platform)
          inboxWarned = false
          if (r.added) console.log(`[platform-inbox] new=${r.added}`)
        } catch (e) {
          if (!inboxWarned) console.warn('[platform-inbox]', (e as Error).message)
          inboxWarned = true
        } finally {
          inboxBusy = false
        }
      }, 60_000)

  // أستاذ نوفا الذكي: جلب تعليقات الدروس كل syncMinutes (5 افتراضيًا)
  let teacherBusy = false
  let teacherLast = 0
  let teacherWarned = false
  const teacherTick = teacher
    ? setInterval(async () => {
        if (teacherBusy) return
        teacherBusy = true
        try {
          const s = await loadTeacherSettings(db)
          if (s.paused || Date.now() - teacherLast < s.syncMinutes * 60_000) return
          teacherLast = Date.now()
          const r = await teacherSync(db, teacher.platform)
          teacherWarned = false
          if (r.inserted || r.closed) console.log(`[teacher] new=${r.inserted} closed=${r.closed}`)
        } catch (e) {
          if (!teacherWarned) console.warn('[teacher]', (e as Error).message)
          teacherWarned = true
        } finally {
          teacherBusy = false
        }
      }, 30_000)
    : null
  if (!teacher) console.warn('[teacher] TEACHER_SERVICE_KEY غير مضبوط: تبويب «أستاذ نوفا الذكي» مطفأ')

  // الرسائل الجماعية في تليغرام: 25 رسالة كل ثانية (حد تليغرام نحو 30/ث)
  let tgBusy = false
  const tgTick = tgDeps
    ? setInterval(async () => {
        if (tgBusy) return
        tgBusy = true
        try {
          const r = await sendBroadcastBatch(tgDeps)
          if (r.sent || r.failed) console.log(`[telegram] sent=${r.sent} failed=${r.failed}`)
        } catch (e) {
          console.error('[telegram]', (e as Error).message)
        } finally {
          tgBusy = false
        }
      }, 1000)
    : null
  if (tgDeps && env('TELEGRAM_WEBHOOK_SECRET').length < 16) console.warn('[telegram] TELEGRAM_WEBHOOK_SECRET قصير أو غائب: التحديثات تُرفض')

  const port = Number(env('PORT', '8790'))
  server.listen(port, () => console.log(`nova-agent listening on :${port} (${db.kind})`))
  const stop = async () => {
    clearInterval(tick)
    clearInterval(sendTick)
    if (tgTick) clearInterval(tgTick)
    if (inboxTick) clearInterval(inboxTick)
    if (teacherTick) clearInterval(teacherTick)
    server.close()
    await db.close()
    process.exit(0)
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
