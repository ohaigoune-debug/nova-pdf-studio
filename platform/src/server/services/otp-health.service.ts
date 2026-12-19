/**
 * صحة رمز التحقق (19 ديسمبر 2026، ملاحظة المالك: «أحيانًا لا يصل الرمز فعلًا»).
 *
 * يجيب عن ثلاثة أسئلة من البيانات الموجودة (otp_codes وسجل التدقيق)، بلا جدول جديد:
 *  1) كم «محاولة» (هاتف + غرض) طلبت رمزًا في المدة، وكم منها نجح؟ وأي متعامل أضعف؟
 *  2) كم رمزًا رفضه المزوّد عند الإرسال (لا يوجد له حدث otp.request)؟
 *  3) من طلب الرمز ولم ينجح حتى الآن؟ (ليتصل به المدير التنفيذي)
 *
 * حدّ مهم: المنصة تعرف أن المزوّد «قبل» الرسالة، لا أنها وصلت إلى الهاتف. فنسبة النجاح هنا هي الأثر الظاهر:
 * من أدخل الرمز الصحيح. للمشرف العام والمدير التنفيذي.
 */
import { and, desc, eq, gte, inArray, isNotNull } from 'drizzle-orm'
import type { Db } from '@/server/db/connect'
import { auditLogs, otpCodes, profiles } from '@/server/db/schema'
import type { OtpPurpose } from '@/server/db/schema/enums'
import { assertRole, type Actor } from '@/server/lib/actor'

export const OTP_HEALTH_WINDOWS = [24, 168] as const
export const OTP_HEALTH_DEFAULT_WINDOW = 24
/** محاولة لم تنجح تُعدّ «عالقة» بعد هذه الدقائق من آخر طلب (قبلها قد يكون التلميذ ما زال يكتب الرمز) */
export const OTP_STUCK_AFTER_MINUTES = 10
const MAX_STUCK = 60
const MAX_CODES = 20_000

export type OtpOperator = 'OOREDOO' | 'MOBILIS' | 'DJEZZY'
export const OTP_OPERATOR_AR: Record<OtpOperator, string> = { OOREDOO: 'أوريدو (05)', MOBILIS: 'موبيليس (06)', DJEZZY: 'جازي (07)' }
export const OTP_PURPOSE_AR: Record<OtpPurpose, string> = { REGISTER: 'التسجيل', ORDER: 'طلب دورة', CLAIM: 'مطالبة', RECOVER: 'استرجاع كلمة السر', POS: 'نقطة بيع' }

/** المتعامل من بادئة الرقم (تقريب: لا يعرف من نقل رقمه إلى متعامل آخر) */
export function operatorOf(phone: string): OtpOperator {
  return phone.startsWith('05') ? 'OOREDOO' : phone.startsWith('06') ? 'MOBILIS' : 'DJEZZY'
}

export interface OtpHealthBucket {
  sessions: number
  verified: number
  /** نسبة النجاح 0–100، أو null إن لم توجد محاولات */
  rate: number | null
}

export interface OtpStuckRow {
  phone: string
  operator: OtpOperator
  purpose: OtpPurpose
  requests: number
  wrongAttempts: number
  /** رُفض إرسال كل رموزه عند المزوّد */
  sendFailed: boolean
  lastAt: Date
  userId: string | null
  fullName: string | null
}

export interface OtpHealth {
  windowHours: number
  since: Date
  total: OtpHealthBucket
  byOperator: (OtpHealthBucket & { operator: OtpOperator })[]
  byPurpose: (OtpHealthBucket & { purpose: OtpPurpose })[]
  /** رموز رفضها المزوّد عند الإرسال */
  sendFailures: number
  codes: number
  /** محاولات طلبت أكثر من رمز وأدخلت رمزًا خاطئًا: قد يكون الرمز الأول وصل متأخرًا بعد إلغائه */
  retriedWithWrongCode: number
  stuck: OtpStuckRow[]
  stuckTotal: number
  truncated: boolean
}

/** «مرة واحدة / مرتين / 3 مرات» */
export function timesLabel(n: number): string {
  return n === 1 ? 'مرة واحدة' : n === 2 ? 'مرتين' : n <= 10 ? `${n} مرات` : `${n} مرة`
}

const bucket = (sessions: number, verified: number): OtpHealthBucket => ({ sessions, verified, rate: sessions ? Math.round((verified / sessions) * 100) : null })

export function normalizeOtpHealthWindow(hours?: number): number {
  return (OTP_HEALTH_WINDOWS as readonly number[]).includes(hours ?? NaN) ? hours! : OTP_HEALTH_DEFAULT_WINDOW
}

export async function otpHealth(db: Db, actor: Actor, options: { windowHours?: number; now?: Date } = {}): Promise<OtpHealth> {
  assertRole(actor, 'SUPER_ADMIN', 'EXECUTIVE')
  const windowHours = normalizeOtpHealthWindow(options.windowHours)
  const now = options.now ?? new Date()
  const since = new Date(now.getTime() - windowHours * 3_600_000)

  const codes = await db
    .select({ id: otpCodes.id, phone: otpCodes.phone, purpose: otpCodes.purpose, userId: otpCodes.userId, attempts: otpCodes.attempts, createdAt: otpCodes.createdAt })
    .from(otpCodes)
    .where(gte(otpCodes.createdAt, since))
    .orderBy(desc(otpCodes.createdAt))
    .limit(MAX_CODES + 1)
  const truncated = codes.length > MAX_CODES
  if (truncated) codes.length = MAX_CODES

  // أحداث كل رمز: otp.request = قبِله المزوّد؛ otp.verify ok=true = أُدخل صحيحًا
  const sent = new Set<string>()
  const verified = new Set<string>()
  const ids = codes.map((c) => c.id)
  for (let i = 0; i < ids.length; i += 1000) {
    const rows = await db
      .select({ entityId: auditLogs.entityId, action: auditLogs.action, newValue: auditLogs.newValue })
      .from(auditLogs)
      .where(and(eq(auditLogs.entityType, 'otp'), inArray(auditLogs.entityId, ids.slice(i, i + 1000))))
    for (const r of rows) {
      if (!r.entityId) continue
      if (r.action === 'otp.request') sent.add(r.entityId)
      else if (r.action === 'otp.verify' && r.newValue?.ok === true) verified.add(r.entityId)
    }
  }

  interface Session { phone: string; purpose: OtpPurpose; requests: number; sentCount: number; wrong: number; ok: boolean; firstAt: Date; lastAt: Date; userId: string | null }
  const sessions = new Map<string, Session>()
  // الرموز مرتبة من الأحدث: أول ما نراه هو آخر طلب
  for (const c of codes) {
    const key = `${c.purpose}:${c.phone}`
    let s = sessions.get(key)
    if (!s) {
      s = { phone: c.phone, purpose: c.purpose as OtpPurpose, requests: 0, sentCount: 0, wrong: 0, ok: false, firstAt: c.createdAt, lastAt: c.createdAt, userId: null }
      sessions.set(key, s)
    }
    s.requests++
    if (sent.has(c.id)) s.sentCount++
    if (verified.has(c.id)) s.ok = true
    s.wrong += c.attempts
    if (c.createdAt < s.firstAt) s.firstAt = c.createdAt
    if (!s.userId && c.userId) s.userId = c.userId
  }
  const all = [...sessions.values()]

  // هاتف تأكّد بطريق آخر (اتصال مركز الاتصال مثلًا) بعد أول طلب: ليس عالقًا
  const pendingPhones = [...new Set(all.filter((s) => !s.ok).map((s) => s.phone))]
  const confirmed = new Map<string, Date>()
  for (let i = 0; i < pendingPhones.length; i += 1000) {
    const rows = await db
      .select({ phone: profiles.phone, at: profiles.phoneVerifiedAt })
      .from(profiles)
      .where(and(inArray(profiles.phone, pendingPhones.slice(i, i + 1000)), isNotNull(profiles.phoneVerifiedAt)))
    for (const r of rows) if (r.phone && r.at) confirmed.set(r.phone, r.at)
  }
  for (const s of all) {
    const at = confirmed.get(s.phone)
    if (!s.ok && s.purpose === 'REGISTER' && at && at >= s.firstAt) s.ok = true
  }

  const count = (list: Session[]) => bucket(list.length, list.filter((s) => s.ok).length)
  const operators: OtpOperator[] = ['OOREDOO', 'MOBILIS', 'DJEZZY']
  const purposes = [...new Set(all.map((s) => s.purpose))]
  const stuckBefore = now.getTime() - OTP_STUCK_AFTER_MINUTES * 60_000
  const stuckAll = all.filter((s) => !s.ok && s.lastAt.getTime() <= stuckBefore).sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime())
  const shown = stuckAll.slice(0, MAX_STUCK)

  const userIds = [...new Set(shown.map((s) => s.userId).filter((x): x is string => !!x))]
  const names = userIds.length ? await db.select({ userId: profiles.userId, fullName: profiles.fullName }).from(profiles).where(inArray(profiles.userId, userIds)) : []
  const nameOf = new Map(names.map((n) => [n.userId, n.fullName]))

  return {
    windowHours,
    since,
    total: count(all),
    byOperator: operators.map((operator) => ({ operator, ...count(all.filter((s) => operatorOf(s.phone) === operator)) })),
    byPurpose: purposes.map((purpose) => ({ purpose, ...count(all.filter((s) => s.purpose === purpose)) })).sort((a, b) => b.sessions - a.sessions),
    sendFailures: codes.filter((c) => !sent.has(c.id)).length,
    codes: codes.length,
    retriedWithWrongCode: all.filter((s) => s.requests >= 2 && s.wrong >= 1).length,
    stuck: shown.map((s) => ({
      phone: s.phone,
      operator: operatorOf(s.phone),
      purpose: s.purpose,
      requests: s.requests,
      wrongAttempts: s.wrong,
      sendFailed: s.sentCount === 0,
      lastAt: s.lastAt,
      userId: s.userId,
      fullName: s.userId ? (nameOf.get(s.userId) ?? null) : null
    })),
    stuckTotal: stuckAll.length,
    truncated
  }
}
