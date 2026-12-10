/**
 * إرسال الرسائل القصيرة عبر واجهة مجرّدة (على غرار mailer.ts). الاختيار من البيئة:
 *   SMS_PROVIDER=console (افتراضي: يطبع في السجل) | webhook (POST JSON إلى SMS_WEBHOOK_URL) | suivisms | netbeopen (بوابة جزائرية، نص حرّ باسم مرسِل معتمد)
 * مفتاح SuiviSMS يأتي من SUIVISMS_API_KEY في البيئة، أو من إعداد `sms.credentials` المحفوظ مشفّراً من لوحة الإدارة
 * (يتقدّم على البيئة). لا يُسجَّل المفتاح كاملاً أبداً ولا يصل إلى المتصفح.
 */
import { eq } from 'drizzle-orm'
import type { Db } from '@/server/db/connect'
import { appSettings } from '@/server/db/schema'
import { seal, unseal } from './secret-box'

export interface SmsMessage {
  to: string
  /** النص الحرّ (console/webhook، وsandbox SuiviSMS) */
  text: string
  /** متغيّرات القالب المعتمد لدى SuiviSMS (مثل {name, code}) — الإرسال الحيّ لا يقبل نصاً حرّاً */
  variables?: Record<string, string>
}

export class SmsError extends Error {
  constructor(
    message: string,
    readonly status = 500,
    readonly code: string | null = null
  ) {
    super(message)
    this.name = 'SmsError'
  }
}

export interface SmsSender {
  readonly name: string
  send(m: SmsMessage): Promise<void>
  /** تحدّي OTP تولّده البوابة (SuiviSMS): يعمل من يوم إنشاء المفتاح بلا قالب معتمد */
  sendOtp?(to: string, idempotencyKey: string): Promise<{ id: string }>
  verifyOtp?(challengeId: string, code: string): Promise<{ ok: boolean; status: string }>
}

/**
 * SuiviSMS (suivisms.com) — بوابة جزائرية تغطّي Mobilis/Djezzy/Ooredoo، 10 دج للرسالة (إرسال OTP وإعادته محسوبان؛ التحقق مجاني).
 * من توثيق الحساب (نُقل من NOVA COMMERCE packages/core/src/sms/suivisms.ts):
 * - الأساس https://suivisms.com، كل المسارات تحت /v1/؛ مفاتيح الاختبار (sv_test_…) تستعمل /v1/sandbox/….
 * - Authorization: Bearer <key>. النطاقات messages:send, otp:send, otp:verify تُختار عند إنشاء المفتاح.
 * - POST /v1/messages: { to, template_id, variables } — لا نصّ حرّ ولا حقل مرسِل. القالب معاملاتي معتمد (1–5 متغيّرات ≤ 40 حرفاً).
 *   Sandbox: template_id "tpl_test_transactional" والحقل اسمه "fields".
 * - POST /v1/otp/challenges: { to } → تحدّي (كود 4 أرقام، 3 محاولات)؛ التحقق POST /v1/otp/challenges/{id}/verify { code }.
 * - ترويسة Idempotency-Key إلزامية في POST (8–128 حرفاً ^[A-Za-z0-9][A-Za-z0-9._:-]+$).
 * - الأرقام بالصيغة الدولية فقط "+213…".
 */
export const SUIVISMS = {
  baseUrl: 'https://suivisms.com',
  sandboxPrefix: '/v1/sandbox',
  messagesPath: '/v1/messages',
  otpPath: '/v1/otp/challenges',
  otpVerifyPath: (id: string) => `/v1/otp/challenges/${encodeURIComponent(id)}/verify`,
  sandboxTemplateId: 'tpl_test_transactional',
  idempotencyPattern: /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/,
  timeoutMs: 15_000
} as const

/**
 * NetBeOpen (sms.netbeopen.dz) — بوابة جزائرية تقبل النص الحرّ باسم مرسِل معتمد (مثل MADRASADZ).
 * من «API v1 · aide-mémoire» في لوحة الحساب:
 * - Authorization: Bearer <jeton> دائماً في الترويسة، لا في الرابط.
 * - POST /api/v1/messages { to: ["0661234567"], sender, text, client_ref } (الأرقام المحلية 0XXXXXXXXX).
 * - 429 RATE_LIMITED مع Retry-After: ننتظر ثم نعيد الطلب نفسه بالـ client_ref نفسه؛ 503 SERVICE_BUSY مثله.
 * - الأخطاء {error:{code,message,correlation_id}}. الحالات: PENDING/SUBMITTED/DELIVERED/FAILED/UNKNOWN/CANCELLED.
 * عنوان الأساس قابل للضبط (NETBEOPEN_BASE_URL) لأن المضيف لم يُثبَّت بعد من التوثيق.
 */
export const NETBEOPEN = {
  baseUrl: 'https://sms.netbeopen.dz',
  messagesPath: '/api/v1/messages',
  /** إرسال جماعي: حتى 10000 مستلم بالنص نفسه في طلب واحد (من توثيق الحساب) */
  batchPath: '/api/v1/messages/batch',
  batchChunk: 1000,
  defaultSender: 'MADRASADZ',
  timeoutMs: 15_000,
  maxRetries: 2
} as const

/** 213661234567 / +213… / 661234567 → 0661234567 كما تطلبه البوابة */
export function toLocalAlgerian(phone: string): string {
  const d = phone.replace(/\D/g, '')
  if (d.startsWith('213')) return `0${d.slice(3)}`
  if (d.length === 9) return `0${d}`
  return d
}

export interface NetbeopenOptions {
  baseUrl?: string | null
  sender?: string | null
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
}

export interface NetbeopenSender extends SmsSender {
  readonly senderId: string
  /** النص نفسه إلى عدة مستلمين (مسار Bulk): يُقسَّم تلقائياً إلى دفعات */
  sendBatch(phones: string[], text: string): Promise<{ chunks: number; recipients: number }>
}

export function netbeopenSender(apiKey: string, opts: NetbeopenOptions = {}): NetbeopenSender {
  const base = (opts.baseUrl || process.env.NETBEOPEN_BASE_URL || NETBEOPEN.baseUrl).replace(/\/+$/, '')
  const senderId = opts.sender?.trim() || process.env.NETBEOPEN_SENDER || NETBEOPEN.defaultSender
  const fetchImpl = opts.fetchImpl ?? fetch
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const ref = () => `msd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  /** POST مع إعادة المحاولة عند 429/503 بالـ client_ref نفسه (كما يطلب التوثيق) */
  async function post(path: string, payload: Record<string, unknown>): Promise<void> {
    const body = JSON.stringify({ ...payload, sender: senderId, client_ref: ref() })
    for (let attempt = 0; ; attempt++) {
      let res: Response
      try {
        res = await fetchImpl(`${base}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${apiKey}` },
          body,
          signal: AbortSignal.timeout(NETBEOPEN.timeoutMs)
        })
      } catch (e) {
        throw new SmsError(`NetBeOpen unreachable: ${(e as Error).message}`, 502)
      }
      if ((res.status === 429 || res.status === 503) && attempt < NETBEOPEN.maxRetries) {
        const wait = Math.min(Math.max(Number(res.headers.get('retry-after')) || 1, 1), 10)
        await sleep(wait * 1000)
        continue
      }
      if (res.ok) return
      const text = await res.text()
      let err: { code?: string; message?: string; correlation_id?: string } = {}
      try {
        err = ((JSON.parse(text) as { error?: typeof err }).error ?? {}) as typeof err
      } catch {
        err = {}
      }
      throw new SmsError(`NetBeOpen ${res.status} ${err.code ?? ''}: ${err.message ?? text.slice(0, 200)}${err.correlation_id ? ` (ref ${err.correlation_id})` : ''}`.replace(/\s+:/, ':'), res.status, err.code ?? null)
    }
  }
  return {
    name: 'netbeopen',
    senderId,
    async send(m) {
      await post(NETBEOPEN.messagesPath, { to: [toLocalAlgerian(m.to)], text: m.text })
    },
    async sendBatch(phones, text) {
      const list = Array.from(new Set(phones.map(toLocalAlgerian)))
      let chunks = 0
      for (let i = 0; i < list.length; i += NETBEOPEN.batchChunk) {
        await post(NETBEOPEN.batchPath, { to: list.slice(i, i + NETBEOPEN.batchChunk), text })
        chunks++
      }
      return { chunks, recipients: list.length }
    }
  }
}

/**
 * سبب فشل الإرسال بعبارة يفهمها المشرف (بلا أي توكن). يُعرض في لوحة الإدارة وفي تنبيه المالك فقط، لا للتلاميذ.
 */
export function describeSmsFailure(e: unknown): string {
  if (!(e instanceof SmsError)) return 'خطأ غير متوقع أثناء الإرسال (راجع سجل الخادم)'
  const m = e.message || ''
  if (e.status === 401) return 'المزوّد رفض التوكن (401): التوكن غير صحيح أو ملغى أو من نوع آخر. ولّد توكنًا جديدًا والصقه بالنسخ لا بالكتابة'
  if (e.status === 403) return 'المزوّد رفض الطلب (403): غالبًا عنوان IP الخادم غير مسموح لهذا التوكن'
  if (e.status === 402 || /balance|solde|insufficient|cr[eé]dit/i.test(m)) return 'رصيد الرسائل لدى المزوّد غير كافٍ: اشحن الحساب'
  if (e.status === 429) return 'المزوّد يحدّ سرعة الإرسال (429): أعد المحاولة بعد قليل'
  if (e.status === 422 || e.status === 400) return `المزوّد رفض الرسالة أو الرقم (${e.status}${e.code ? ` ${e.code}` : ''}): تحقق من اسم المرسِل والنص والرقم`
  if (e.status === 502 || /unreachable/i.test(m)) return 'تعذّر الوصول إلى المزوّد (شبكة أو انقطاع من جهته)'
  if (e.status >= 500) return `عطل عند المزوّد (${e.status}): أعد المحاولة لاحقًا`
  return `فشل الإرسال (${e.status}${e.code ? ` ${e.code}` : ''})`
}

/* ------------- مفتاح الرسائل الترويجية (مسار Bulk): منفصل عن مفتاح OTP/الإشعارات ------------- */

export const SMS_BULK_SETTINGS_KEY = 'sms.bulk.credentials'

/** يحفظ توكن مسار Bulk مشفّراً. الترويج لا يمرّ أبداً بتوكن Transactionnel/OTP (قد يحظره المشغّلون ويضرّ باسم المرسل). */
export async function saveBulkSmsKey(db: Db, apiKey: string): Promise<{ hint: string }> {
  const key = apiKey.replace(/\s+/g, '')
  if (key.length < 8 || key.length > 400) throw new Error('sms key shape')
  const stored = { key: seal(key, SEAL_PURPOSE), hint: key.slice(-4), updatedAt: new Date().toISOString() }
  await db
    .insert(appSettings)
    .values({ key: SMS_BULK_SETTINGS_KEY, value: stored })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: stored, updatedAt: new Date() } })
  return { hint: stored.hint }
}

export async function clearBulkSmsKey(db: Db): Promise<void> {
  await db.delete(appSettings).where(eq(appSettings.key, SMS_BULK_SETTINGS_KEY))
}

async function readBulkStored(db: Db): Promise<{ key: string; hint: string; updatedAt: string } | null> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, SMS_BULK_SETTINGS_KEY)).limit(1)
  const v = row?.value as { key?: string; hint?: string; updatedAt?: string } | undefined
  return v?.key ? { key: v.key, hint: v.hint ?? '', updatedAt: v.updatedAt ?? '' } : null
}

export async function bulkSmsStatus(db: Db): Promise<{ configured: boolean; hint: string | null; updatedAt: string | null; unusable: boolean }> {
  const s = await readBulkStored(db)
  if (!s) return { configured: false, hint: null, updatedAt: null, unusable: false }
  const usable = unseal(s.key, SEAL_PURPOSE) !== null
  return { configured: usable, hint: s.hint, updatedAt: s.updatedAt, unusable: !usable }
}

let bulkOverride: NetbeopenSender | null = null
/** مرسِل الترويج: توكن Bulk فقط، ولا رجوع إلى مفتاح OTP. يرمي إن لم يُضبط. */
export async function getBulkSender(db: Db): Promise<NetbeopenSender> {
  if (bulkOverride) return bulkOverride
  const s = await readBulkStored(db)
  const key = s ? unseal(s.key, SEAL_PURPOSE) : null
  if (!key) throw new SmsError('الرسائل الترويجية تحتاج توكن مسار Bulk: ألصقه في صفحة الرسائل الترويجية', 400, 'bulk_key_missing')
  return netbeopenSender(key)
}

/** للاختبارات فقط */
export function setBulkSenderForTests(s: NetbeopenSender | null) {
  bulkOverride = s
}

export const SMS_SETTINGS_KEY = 'sms.credentials'
const SEAL_PURPOSE = 'sms'

export const SMS_PROVIDERS = ['console', 'webhook', 'suivisms', 'netbeopen'] as const
export type SmsProviderName = (typeof SMS_PROVIDERS)[number]

/** 05xxxxxxxx / 213… → +213… كما تطلبه البوابة */
export function toInternational(phone: string): string {
  const d = phone.replace(/\D/g, '')
  if (d.startsWith('213')) return `+${d}`
  if (d.length === 10 && d.startsWith('0')) return `+213${d.slice(1)}`
  if (d.length === 9) return `+213${d}`
  return `+${d}`
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null)

const consoleSender: SmsSender = {
  name: 'console',
  async send(m) {
    if (process.env.NODE_ENV !== 'test') console.log(`[sms] to=${m.to}\n${m.text}`)
  }
}

function webhookSender(url: string, secret?: string): SmsSender {
  return {
    name: 'webhook',
    async send(m) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(secret ? { 'x-sms-secret': secret } : {}) },
        body: JSON.stringify(m),
        signal: AbortSignal.timeout(15_000)
      })
      if (!res.ok) throw new Error(`sms HTTP ${res.status}`)
    }
  }
}

export interface SuivismsOptions {
  baseUrl?: string | null
  /** معرّف القالب المعتمد (متغيّراته name وcode)؛ بدونه: تحدّي OTP البوابة ولا رسائل حرّة حيّة */
  templateId?: string | null
  sandbox?: boolean
  fetchImpl?: typeof fetch
}

export function suivismsSender(apiKey: string, opts: SuivismsOptions = {}): SmsSender & { readonly templateId: string | null; readonly sandbox: boolean } {
  const sandbox = opts.sandbox ?? apiKey.startsWith('sv_test_')
  const base = (opts.baseUrl || process.env.SUIVISMS_BASE_URL || SUIVISMS.baseUrl).replace(/\/+$/, '')
  const templateId = opts.templateId?.trim() || null
  const fetchImpl = opts.fetchImpl ?? fetch
  const path = (live: string) => (sandbox ? live.replace(/^\/v1/, SUIVISMS.sandboxPrefix) : live)
  const headers = (idempotencyKey?: string) => {
    const h: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${apiKey}` }
    if (idempotencyKey) {
      if (!SUIVISMS.idempotencyPattern.test(idempotencyKey)) throw new SmsError(`Idempotency key "${idempotencyKey}" does not match the gateway's pattern`)
      h['idempotency-key'] = idempotencyKey
    }
    return h
  }
  async function call(url: string, init: RequestInit): Promise<Record<string, unknown>> {
    let res: Response
    try {
      res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(SUIVISMS.timeoutMs) })
    } catch (e) {
      throw new SmsError(`SuiviSMS unreachable: ${(e as Error).message}`, 502)
    }
    const text = await res.text()
    let json: Record<string, unknown> | null = null
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null
    } catch {
      json = null
    }
    if (!res.ok) {
      const err = (json?.error ?? {}) as { code?: string; message?: string }
      throw new SmsError(`SuiviSMS ${res.status} ${err.code ?? ''}: ${err.message ?? err.code ?? text.slice(0, 200) ?? res.statusText}`.replace(/\s+:/, ':'), res.status, err.code ?? null)
    }
    return json ?? {}
  }
  const idem = (prefix: string) => `${prefix}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 10)}`
  return {
    name: 'suivisms',
    templateId,
    sandbox,
    async send(m) {
      if (!templateId && !sandbox) throw new SmsError('SuiviSMS live sends need an approved template_id (free-form text is not accepted)', 500, 'template_required')
      const variables = m.variables ?? { name: 'مدرسة', code: m.text.slice(0, 40) }
      const body = sandbox ? { to: toInternational(m.to), template_id: SUIVISMS.sandboxTemplateId, fields: variables } : { to: toInternational(m.to), template_id: templateId, variables }
      await call(`${base}${path(SUIVISMS.messagesPath)}`, { method: 'POST', headers: headers(idem('msg')), body: JSON.stringify(body) })
    },
    async sendOtp(to, idempotencyKey) {
      const json = await call(`${base}${path(SUIVISMS.otpPath)}`, { method: 'POST', headers: headers(idempotencyKey), body: JSON.stringify({ to: toInternational(to) }) })
      const id = str(json.id)
      if (!id) throw new SmsError('SuiviSMS answered without an OTP id', 502)
      return { id }
    },
    async verifyOtp(challengeId, code) {
      try {
        const json = await call(`${base}${path(SUIVISMS.otpVerifyPath(challengeId))}`, { method: 'POST', headers: headers(), body: JSON.stringify({ code }) })
        const status = str(json.status) ?? 'failed'
        return { ok: status === 'verified', status }
      } catch (e) {
        // الكود الخاطئ يعود خطأ 4xx لدى بعض البوابات: «غير متحقَّق»، أما 5xx فيبقى صاخباً
        if (e instanceof SmsError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 403) {
          const c = e.code ?? ''
          return { ok: false, status: /expired/.test(c) ? 'expired' : /attempt|locked|too_many/.test(c) ? 'failed' : 'wrong' }
        }
        throw e
      }
    }
  }
}

/* ----------------------- المفتاح المحفوظ من لوحة الإدارة ----------------------- */

interface StoredSms {
  key: string
  hint: string
  /** معرّف القالب المعتمد لدى SuiviSMS (كان يُسمّى sender) */
  sender: string | null
  updatedAt: string
}

async function readStored(db: Db): Promise<StoredSms | null> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, SMS_SETTINGS_KEY)).limit(1)
  const v = row?.value as Partial<StoredSms> | undefined
  if (!v?.key) return null
  return { key: v.key, hint: v.hint ?? '', sender: v.sender ?? null, updatedAt: v.updatedAt ?? '' }
}

/** يحفظ مفتاح SuiviSMS مشفّراً (المشرف وحده يستدعيه من خدمة/إجراء مصرّح) */
export async function saveSmsKey(db: Db, apiKey: string, sender?: string | null): Promise<{ hint: string }> {
  const key = apiKey.replace(/\s+/g, '')
  if (key.length < 8 || key.length > 400) throw new Error('sms key shape')
  if (sender && !/^[A-Za-z0-9_.:-]{3,80}$/.test(sender.trim())) throw new Error('sms template shape')
  const stored: StoredSms = { key: seal(key, SEAL_PURPOSE), hint: key.slice(-4), sender: sender?.trim() || null, updatedAt: new Date().toISOString() }
  await db
    .insert(appSettings)
    .values({ key: SMS_SETTINGS_KEY, value: stored })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: stored, updatedAt: new Date() } })
  cached = null
  cachedSig = null
  return { hint: stored.hint }
}

export async function clearSmsKey(db: Db): Promise<void> {
  await db.delete(appSettings).where(eq(appSettings.key, SMS_SETTINGS_KEY))
  cached = null
  cachedSig = null
}

export interface SmsStatus {
  provider: SmsProviderName
  /** مصدر مفتاح suivisms إن وُجد */
  keySource: 'admin' | 'env' | 'none'
  hint: string | null
  sender: string | null
  updatedAt: string | null
  /** المفتاح المحفوظ لا يُفتح (تغيّر SESSION_SECRET) */
  unusable: boolean
}

/** ما تعرضه لوحة الإدارة: بلا المفتاح نفسه */
export async function smsStatus(db: Db): Promise<SmsStatus> {
  const provider = envProvider()
  const s = await readStored(db)
  const unusable = Boolean(s && unseal(s.key, SEAL_PURPOSE) === null)
  const envKey = provider === 'netbeopen' ? process.env.NETBEOPEN_API_KEY : process.env.SUIVISMS_API_KEY
  const keySource: SmsStatus['keySource'] = s && !unusable ? 'admin' : envKey ? 'env' : 'none'
  return { provider, keySource, hint: s?.hint ?? null, sender: s?.sender ?? process.env.SUIVISMS_SENDER ?? null, updatedAt: s?.updatedAt ?? null, unusable }
}

function envProvider(): SmsProviderName {
  const p = (process.env.SMS_PROVIDER ?? 'console').toLowerCase()
  return (SMS_PROVIDERS as readonly string[]).includes(p) ? (p as SmsProviderName) : 'console'
}

let override: SmsSender | null = null
let cached: SmsSender | null = null
/** بصمة الإعداد الذي بُني منه `cached`: مزوّد + تاريخ حفظ المفتاح + آخر أحرفه (لا المفتاح نفسه) */
let cachedSig: string | null = null

function storedSig(p: SmsProviderName, s: StoredSms | null): string {
  return `${p}|${s?.updatedAt ?? ''}|${s?.hint ?? ''}|${s?.sender ?? ''}`
}

/**
 * المرسِل الفعّال: يُبنى من المفتاح المحفوظ (أو البيئة) ويُخزَّن ما دام الإعداد لم يتغيّر.
 * التطبيق عدة عمليات (WEB_CONCURRENCY): حفظ مفتاح جديد يمرّ بعملية واحدة فقط، فكانت البقية تحتفظ
 * بالمفتاح القديم حتى إعادة التشغيل (رسالة تنجح ثم 401 بعد إلغاء التوكن القديم). لذلك نقارن في كل
 * استدعاء بصمة الإعداد المحفوظ في القاعدة (قراءة صفّ واحد) ونعيد البناء عند تغيّرها.
 */
export async function getSmsSender(db?: Db): Promise<SmsSender> {
  if (override) return override
  const p = envProvider()
  const usesStoredKey = p === 'suivisms' || p === 'netbeopen'
  const s = usesStoredKey && db ? await readStored(db) : null
  const sig = storedSig(p, s)
  if (cached && (!usesStoredKey || !db || sig === cachedSig)) return cached
  if (p === 'webhook' && process.env.SMS_WEBHOOK_URL) cached = webhookSender(process.env.SMS_WEBHOOK_URL, process.env.SMS_WEBHOOK_SECRET)
  else if (p === 'suivisms') {
    const adminKey = s ? unseal(s.key, SEAL_PURPOSE) : null
    const key = adminKey ?? process.env.SUIVISMS_API_KEY ?? null
    if (key) cached = suivismsSender(key, { templateId: s?.sender ?? process.env.SUIVISMS_TEMPLATE_ID ?? null })
    else {
      if (process.env.NODE_ENV !== 'test') console.warn('[sms] SMS_PROVIDER=suivisms بلا مفتاح — تُطبع الرسائل في السجل')
      cached = consoleSender
    }
  } else if (p === 'netbeopen') {
    const key = (s ? unseal(s.key, SEAL_PURPOSE) : null) ?? process.env.NETBEOPEN_API_KEY ?? null
    if (key) cached = netbeopenSender(key)
    else {
      if (process.env.NODE_ENV !== 'test') console.warn('[sms] SMS_PROVIDER=netbeopen بلا مفتاح — تُطبع الرسائل في السجل')
      cached = consoleSender
    }
  } else cached = consoleSender
  cachedSig = db ? sig : null
  return cached
}

export async function sendSms(db: Db, m: SmsMessage): Promise<void> {
  const s = await getSmsSender(db)
  await s.send(m)
}

/** رسالة اختبار من لوحة الإدارة للتحقّق من الإعداد؛ تُرجع اسم المزوّد المستعمل */
export async function testSmsSend(db: Db, to: string): Promise<{ provider: string }> {
  const s = await getSmsSender(db)
  // مع SuiviSMS بلا قالب: تحدّي OTP حقيقي (هو ما سيصل الزبون فعلاً)
  if (s.name === 'suivisms' && !(s as { templateId?: string | null }).templateId && s.sendOtp) {
    await s.sendOtp(to, `test:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 10)}`)
    return { provider: 'suivisms (otp)' }
  }
  await s.send({ to, text: 'مدرسة: رسالة اختبار — إعداد الرسائل القصيرة يعمل.', variables: { name: 'مدرسة', code: '0000' } })
  return { provider: s.name }
}

/** للاختبارات فقط */
export function setSmsSenderForTests(s: SmsSender | null) {
  override = s
  cached = null
  cachedSig = null
}

/* ------------- رصيد NetBeOpen: يُجلب من البوابة إن وُجد مسار الرصيد ------------- */

/**
 * مسار الرصيد غير مذكور في «aide-mémoire» الذي بين أيدينا، فنجرّب المسارات المعتادة بالترتيب (GET وBearer)،
 * أو المسار المضبوط في NETBEOPEN_BALANCE_PATH. أول ردّ 200 فيه رقم تحت مفتاح يشبه الرصيد يُعتمد.
 */
export const NETBEOPEN_BALANCE_PATHS = ['/api/v1/balance', '/api/v1/account/balance', '/api/v1/account', '/api/v1/me', '/api/v1/credits'] as const

/** أول رقم تحت مفتاح يشبه الرصيد (balance/credit/solde/remaining/units) حتى عمق 3 */
export function pickBalance(json: unknown, depth = 0): number | null {
  if (depth > 3 || !json || typeof json !== 'object') return null
  const entries = Object.entries(json as Record<string, unknown>)
  for (const [k, v] of entries) {
    if (!/balance|credit|solde|remaining|units|quota/i.test(k)) continue
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(v) ? Number(v) : null
    if (n !== null && Number.isFinite(n)) return n
  }
  for (const [, v] of entries) {
    const n = pickBalance(v, depth + 1)
    if (n !== null) return n
  }
  return null
}

export type SmsBalance = { ok: true; value: number; path: string } | { ok: false; reason: string }

export async function netbeopenBalance(apiKey: string, opts: { baseUrl?: string | null; fetchImpl?: typeof fetch; paths?: readonly string[] } = {}): Promise<SmsBalance> {
  const base = (opts.baseUrl || process.env.NETBEOPEN_BASE_URL || NETBEOPEN.baseUrl).replace(/\/+$/, '')
  const fetchImpl = opts.fetchImpl ?? fetch
  const env = process.env.NETBEOPEN_BALANCE_PATH?.trim()
  const paths = opts.paths ?? (env ? [env] : NETBEOPEN_BALANCE_PATHS)
  let last = 'لم يُعثر على مسار الرصيد'
  for (const path of paths) {
    try {
      const res = await fetchImpl(`${base}${path}`, { headers: { accept: 'application/json', authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(5000) })
      if (res.status === 401 || res.status === 403) return { ok: false, reason: 'التوكن مرفوض عند طلب الرصيد' }
      if (!res.ok) continue
      const value = pickBalance(await res.json().catch(() => null))
      if (value !== null) return { ok: true, value, path }
    } catch {
      last = 'تعذّر الاتصال بـ NetBeOpen'
    }
  }
  return { ok: false, reason: last }
}

let balanceCache: { at: number; value: SmsBalance } | null = null
/** رصيد حساب NetBeOpen بتوكن Bulk (أو توكن الرسائل العادي إن لم يُضبط)، مع ذاكرة دقيقة واحدة */
export async function smsAccountBalance(db: Db, opts: { fresh?: boolean; fetchImpl?: typeof fetch } = {}): Promise<SmsBalance> {
  if (!opts.fresh && balanceCache && Date.now() - balanceCache.at < 60_000) return balanceCache.value
  const bulk = await readBulkStored(db)
  const otp = await readStored(db)
  const key = (bulk ? unseal(bulk.key, SEAL_PURPOSE) : null) ?? (otp ? unseal(otp.key, SEAL_PURPOSE) : null) ?? process.env.NETBEOPEN_API_KEY ?? null
  const value: SmsBalance = key ? await netbeopenBalance(key, { fetchImpl: opts.fetchImpl }) : { ok: false, reason: 'لا توكن رسائل مضبوط' }
  balanceCache = { at: Date.now(), value }
  return value
}
