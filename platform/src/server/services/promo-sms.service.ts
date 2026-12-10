/**
 * الرسائل الترويجية لمشتركي المنصة (مسار Bulk فقط، توكن منفصل عن OTP).
 * الجمهور: كل التلاميذ بهاتف مؤكَّد | مشتركو دورة نشطون | تلاميذ شعبة. يُستبعد من ألغى الاشتراك (opt-out) ومن حسابه غير ACTIVE.
 * الإرسال محمي: سوبر أدمن + تأكيد العدد + سقف + سجلّ تدقيق + مرة واحدة كل دقيقة.
 */
import { and, asc, desc, eq, gte, isNull, isNotNull, sql } from 'drizzle-orm'
import type { Db } from '@/server/db/connect'
import { appSettings, auditLogs, courseEnrollments, courses, profiles, students, users, wilayas } from '@/server/db/schema'
import { AppError } from '@/server/lib/errors'
import { checkRateLimit } from '@/server/lib/rate-limit'
import { describeSmsFailure, getBulkSender, SmsError } from '@/server/lib/sms'

export const PROMO_OPTOUT_KEY = 'promo.sms.optout'
export const PROMO_MAX_RECIPIENTS = 5000
export const PROMO_STOP_HINT = 'للإلغاء أرسل STOP'

/** أرقام محددة (فرد أو أكثر): حتى 200 رقم مكتوبة يدويًا */
export const PROMO_MAX_MANUAL = 200
/** WILAYA: تلاميذ ولاية (لمراجعة حضورية مثلًا)، ويمكن حصرهم في مشتركي دورة */
export type PromoAudience = { kind: 'ALL' } | { kind: 'COURSE'; courseId: string } | { kind: 'STREAM'; streamId: string } | { kind: 'WILAYA'; wilayaId: string; courseId?: string | null } | { kind: 'PHONES'; phones: string[] }

/** 05/06/07 + 8 أرقام؛ يقبل +213 و00213 والفراغات. غير ذلك → null */
export function normalizeDzMobile(raw: string | null | undefined): string | null {
  if (!raw) return null
  let p = raw.replace(/[\s\-().]/g, '')
  if (p.startsWith('+213')) p = '0' + p.slice(4)
  else if (p.startsWith('00213')) p = '0' + p.slice(5)
  else if (p.startsWith('213') && p.length === 12) p = '0' + p.slice(3)
  return /^0[5-7]\d{8}$/.test(p) ? p : null
}

/** عدد الرسائل (شرائح) للنص: عربي = UCS-2 → 70 حرفاً للأولى ثم 67 */
export function smsSegments(text: string): { length: number; unicode: boolean; segments: number } {
  const length = Array.from(text).length
  const unicode = /[^\x00-\x7F]/.test(text)
  const single = unicode ? 70 : 160
  const multi = unicode ? 67 : 153
  return { length, unicode, segments: length === 0 ? 0 : length <= single ? 1 : Math.ceil(length / multi) }
}

export async function getOptOut(db: Db): Promise<string[]> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, PROMO_OPTOUT_KEY)).limit(1)
  const v = row?.value
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

export async function addOptOut(db: Db, phone: string): Promise<void> {
  const p = normalizeDzMobile(phone)
  if (!p) throw new AppError('VALIDATION', { field: 'phone' })
  const list = Array.from(new Set([...(await getOptOut(db)), p]))
  await db.insert(appSettings).values({ key: PROMO_OPTOUT_KEY, value: list }).onConflictDoUpdate({ target: appSettings.key, set: { value: list, updatedAt: new Date() } })
}

/** أرقام الجمهور بعد التنظيف والتفريد واستبعاد opt-out */
export async function resolveAudience(db: Db, audience: PromoAudience): Promise<{ phones: string[]; skippedInvalid: number; skippedOptOut: number }> {
  if (audience.kind === 'PHONES') return cleanPhones(db, audience.phones.slice(0, PROMO_MAX_MANUAL).map((phone) => ({ phone })))
  const base = db
    .select({ phone: profiles.phone })
    .from(profiles)
    .innerJoin(users, eq(users.id, profiles.userId))
    .innerJoin(students, eq(students.userId, users.id))
  const conds = [eq(users.status, 'ACTIVE'), isNull(users.deletedAt), isNotNull(profiles.phone), isNotNull(profiles.phoneVerifiedAt)]
  let rows: { phone: string | null }[]
  const activeIn = (courseId: string) => [eq(courseEnrollments.courseId, courseId), eq(courseEnrollments.status, 'ACTIVE'), sql`(${courseEnrollments.expiresAt} is null or ${courseEnrollments.expiresAt} > now())`]
  if (audience.kind === 'COURSE') {
    rows = await base.innerJoin(courseEnrollments, eq(courseEnrollments.studentId, students.id)).where(and(...conds, ...activeIn(audience.courseId)))
  } else if (audience.kind === 'WILAYA') {
    rows = audience.courseId
      ? await base.innerJoin(courseEnrollments, eq(courseEnrollments.studentId, students.id)).where(and(...conds, eq(students.wilayaId, audience.wilayaId), ...activeIn(audience.courseId)))
      : await base.where(and(...conds, eq(students.wilayaId, audience.wilayaId)))
  } else if (audience.kind === 'STREAM') {
    rows = await base.where(and(...conds, eq(students.streamId, audience.streamId)))
  } else {
    rows = await base.where(and(...conds))
  }
  return cleanPhones(db, rows)
}

async function cleanPhones(db: Db, rows: { phone: string | null }[]): Promise<{ phones: string[]; skippedInvalid: number; skippedOptOut: number }> {
  const optOut = new Set(await getOptOut(db))
  const seen = new Set<string>()
  let skippedInvalid = 0
  let skippedOptOut = 0
  for (const r of rows) {
    const p = normalizeDzMobile(r.phone)
    if (!p) {
      skippedInvalid++
      continue
    }
    if (optOut.has(p)) {
      skippedOptOut++
      continue
    }
    seen.add(p)
  }
  return { phones: Array.from(seen), skippedInvalid, skippedOptOut }
}

export interface PromoPreview {
  recipients: number
  skippedInvalid: number
  skippedOptOut: number
  length: number
  segments: number
  unicode: boolean
  totalSegments: number
  overLimit: boolean
}

export async function previewPromo(db: Db, audience: PromoAudience, text: string): Promise<PromoPreview> {
  const a = await resolveAudience(db, audience)
  const s = smsSegments(text)
  return { recipients: a.phones.length, skippedInvalid: a.skippedInvalid, skippedOptOut: a.skippedOptOut, length: s.length, segments: s.segments, unicode: s.unicode, totalSegments: s.segments * a.phones.length, overLimit: a.phones.length > PROMO_MAX_RECIPIENTS }
}

function cleanText(text: string): string {
  const t = text.trim()
  if (t.length < 5 || t.length > 600) throw new AppError('VALIDATION', { field: 'text' })
  return t
}

/** رسالة تجريبية إلى رقم المشرف قبل الإرسال الجماعي */
export async function sendPromoTest(db: Db, phone: string, text: string): Promise<void> {
  const p = normalizeDzMobile(phone)
  if (!p) throw new AppError('VALIDATION', { field: 'phone' })
  const sender = await getBulkSender(db)
  try {
    await sender.sendBatch([p], cleanText(text))
  } catch (e) {
    if (e instanceof SmsError) throw new AppError('SMS_SEND_FAILED', { adminMessage: describeSmsFailure(e) })
    throw e
  }
}

/** الإرسال الجماعي. expectedRecipients يجب أن يطابق العدد الحالي (يمنع الإرسال لجمهور تغيّر بعد المعاينة). */
export async function sendPromo(db: Db, input: { audience: PromoAudience; text: string; expectedRecipients: number }): Promise<{ recipients: number; chunks: number }> {
  const text = cleanText(input.text)
  const a = await resolveAudience(db, input.audience)
  if (a.phones.length === 0) throw new AppError('VALIDATION', { field: 'audience' })
  if (a.phones.length > PROMO_MAX_RECIPIENTS) throw new AppError('VALIDATION', { field: 'audience' })
  if (a.phones.length !== input.expectedRecipients) throw new AppError('VALIDATION', { field: 'audience', reason: 'audience_changed', now: a.phones.length })
  await checkRateLimit(db, { scope: 'promo-sms', subject: 'all', limit: 1, windowSeconds: 60 })
  const sender = await getBulkSender(db)
  try {
    const r = await sender.sendBatch(a.phones, text)
    return { recipients: r.recipients, chunks: r.chunks }
  } catch (e) {
    if (e instanceof SmsError) throw new AppError('SMS_SEND_FAILED', { adminMessage: describeSmsFailure(e) })
    throw e
  }
}

/** سجل الحملات: آخر الإرسالات من سجل التدقيق، وعدد الرسائل (الشرائح) المرسلة هذا الشهر */
export interface PromoHistoryRow {
  at: Date
  audience: string
  recipients: number
  segments: number | null
}

export async function promoHistory(db: Db, now = new Date()): Promise<{ rows: PromoHistoryRow[]; monthSegments: number; monthRecipients: number }> {
  const rows = await db
    .select({ at: auditLogs.createdAt, value: auditLogs.newValue })
    .from(auditLogs)
    .where(eq(auditLogs.action, 'promo_sms.send'))
    .orderBy(desc(auditLogs.createdAt))
    .limit(10)
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const month = await db
    .select({ value: auditLogs.newValue })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, 'promo_sms.send'), gte(auditLogs.createdAt, monthStart)))
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  return {
    rows: rows.map((r) => ({
      at: r.at,
      audience: typeof r.value?.audienceLabel === 'string' ? r.value.audienceLabel : '—',
      recipients: num(r.value?.recipients),
      segments: typeof r.value?.segments === 'number' ? r.value.segments : null
    })),
    monthSegments: month.reduce((n, r) => n + num(r.value?.segments), 0),
    monthRecipients: month.reduce((n, r) => n + num(r.value?.recipients), 0)
  }
}

/** دورات قائمة الجمهور: المحذوفة لا تظهر، ومع كل دورة حالتها وعدد مشتركيها النشطين */
export async function listPromoCourses(db: Db): Promise<{ id: string; title: string; status: string; active: number }[]> {
  return db
    .select({
      id: courses.id,
      title: courses.title,
      status: courses.status,
      active: sql<number>`count(${courseEnrollments.id}) filter (where ${courseEnrollments.status} = 'ACTIVE' and (${courseEnrollments.expiresAt} is null or ${courseEnrollments.expiresAt} > now()))`.mapWith(Number)
    })
    .from(courses)
    .leftJoin(courseEnrollments, eq(courseEnrollments.courseId, courses.id))
    .where(isNull(courses.deletedAt))
    .groupBy(courses.id)
    .orderBy(asc(courses.title))
}

/** الولايات مع عدد التلاميذ النشطين في كل منها (للاختيار في جمهور الرسالة) */
export async function listPromoWilayas(db: Db): Promise<{ id: string; code: string; name: string; students: number }[]> {
  const rows = await db
    .select({ id: wilayas.id, code: wilayas.code, name: wilayas.nameAr, students: sql<number>`count(${students.id}) filter (where ${users.status} = 'ACTIVE' and ${users.deletedAt} is null)`.mapWith(Number) })
    .from(wilayas)
    .leftJoin(students, eq(students.wilayaId, wilayas.id))
    .leftJoin(users, eq(users.id, students.userId))
    .groupBy(wilayas.id)
    // الرمز نص: «2» قبل «10» (الطول ثم الترتيب)
    .orderBy(sql`length(${wilayas.code})`, asc(wilayas.code))
  return rows
}
