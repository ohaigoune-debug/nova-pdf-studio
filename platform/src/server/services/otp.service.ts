/**
 * رموز التحقق بالهاتف (OTP): عند التسجيل، وعند تأكيد الطلب، وللمطالبة والاسترجاع.
 * لا يُخزَّن الرمز إلا HMAC؛ 6 أرقام، صلاحية 5 دقائق، 5 محاولات ثم يُبطل، و3 رموز كحدّ أقصى لكل هاتف/غرض في 10 دقائق.
 * مهلة إعادة الإرسال 60 ثانية مفروضة على الخادم لكل هاتف/غرض، حتى مع الطلبات المتزامنة.
 * في بيئة الاختبار فقط يعود الرمز في النتيجة (devCode) — في الإنتاج لا يُعاد أبداً.
 */
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto'
import { and, desc, eq, gt, isNull, lt, sql } from 'drizzle-orm'
import type { Db } from '@/server/db/connect'
import { otpCodes, profiles, rateLimits } from '@/server/db/schema'
import type { OtpPurpose } from '@/server/db/schema/enums'
import { OTP_PURPOSES } from '@/server/db/schema/enums'
import { writeAudit } from '@/server/lib/audit'
import { sha256 } from '@/server/lib/codes'
import { AppError, assertUuid } from '@/server/lib/errors'
import { checkRateLimit } from '@/server/lib/rate-limit'
import { describeSmsFailure, getSmsSender, sendSms } from '@/server/lib/sms'
import { alertSmsBudget, alertSmsFailure, isSmsBudgetExhausted, reserveSmsBudget, type SmsBudgetAlert } from '@/server/lib/sms-budget'
import { claimVerifiedPhone, isPhoneVerifiedElsewhere } from './phone-ownership.service'

export const OTP_TTL_MS = 5 * 60 * 1000
export const OTP_MAX_ATTEMPTS = 5
export const OTP_RATE = { limit: 3, windowSeconds: 10 * 60 }
export const OTP_RESEND_COOLDOWN_S = 60

const PHONE_RE = /^0[5-7]\d{8}$/

/** يزيل الفراغات والشُّرط ويتحقّق من الصيغة الجزائرية 0[5-7]XXXXXXXX */
export function normalizePhone(raw: string): string {
  const p = (raw ?? '').replace(/[\s\-().]/g, '').replace(/^\+?213/, '0')
  if (!PHONE_RE.test(p)) throw new AppError('VALIDATION', { field: 'phone' })
  return p
}

function hashCode(phone: string, purpose: string, code: string): string {
  const secret = process.env.SESSION_SECRET
  if (!secret) throw new Error('SESSION_SECRET is not configured')
  return createHmac('sha256', secret).update(`otp:${purpose}:${phone}:${code}`).digest('hex')
}

function assertPurpose(p: string): asserts p is OtpPurpose {
  if (!OTP_PURPOSES.includes(p as OtpPurpose)) throw new AppError('VALIDATION', { field: 'purpose' })
}

/** أرقام عربية/فارسية وصفّ AZERTY بلا Shift → أرقام لاتينية (كما في NOVA) */
export function normalizeDigits(raw: string): string {
  const AZERTY: Record<string, string> = { '&': '1', 'é': '2', '"': '3', "'": '4', '(': '5', '-': '6', '§': '6', 'è': '7', _: '8', '!': '8', 'ç': '9', 'à': '0' }
  let t = raw.trim().replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
  if (t && !/\d/.test(t) && t.split('').every((c) => c in AZERTY)) t = t.split('').map((c) => AZERTY[c] ?? '').join('')
  return t.replace(/\D/g, '')
}

export const otpSmsText = (code: string) => `مدرسة: رمز التحقق ${code}. صالح 5 دقائق. لا تشاركه مع أحد.`

export interface RequestOtpInput {
  phone: string
  purpose: OtpPurpose
  userId?: string | null
  ip?: string | null
  /** نص الرسالة لغرض بعينه (نقطة البيع: «أعطه لصاحب المكتبة») — وإلا النص العام */
  smsText?: (code: string) => string
}

export async function requestOtp(db: Db, input: RequestOtpInput, now: Date = new Date()): Promise<{ phone: string; expiresAt: Date; devCode?: string }> {
  assertPurpose(input.purpose)
  const phone = normalizePhone(input.phone)
  if (input.userId) assertUuid(input.userId, 'VALIDATION')
  // رقم مؤكَّد لحساب آخر لا يُؤكَّد لغيره: يُرفض قبل إرسال أي رسالة (لا تُستهلك حصة ولا رصيد)
  if (input.purpose === 'REGISTER' && input.userId && (await isPhoneVerifiedElsewhere(db, phone, input.userId))) throw new AppError('PHONE_TAKEN')
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  const expiresAt = new Date(now.getTime() + OTP_TTL_MS)
  const { row, budgetAlert } = await db.transaction(async (tx) => {
    // صف ثابت لكل هاتف/غرض: القفل يسبق قراءة آخر طلب، حتى عند عدم وجود رمز سابق.
    const key = `otp-resend:${input.purpose.toLowerCase()}:${sha256(phone)}`
    await tx.insert(rateLimits).values({ key, windowStart: now, count: 0, updatedAt: now }).onConflictDoNothing({ target: rateLimits.key })
    const [guard] = await tx.select().from(rateLimits).where(eq(rateLimits.key, key)).for('update').limit(1)
    if (!guard) throw new AppError('INTERNAL')
    const [latest] = await tx.select({ at: otpCodes.createdAt }).from(otpCodes)
      .where(and(eq(otpCodes.phone, phone), eq(otpCodes.purpose, input.purpose)))
      .orderBy(desc(otpCodes.createdAt)).limit(1)
    const lastRequestAt = Math.max(latest?.at.getTime() ?? 0, guard.count > 0 ? guard.windowStart.getTime() : 0)
    const remaining = OTP_RESEND_COOLDOWN_S * 1000 - (now.getTime() - lastRequestAt)
    if (lastRequestAt && remaining > 0) throw new AppError('RATE_LIMITED', { retryAfter: Math.ceil(remaining / 1000) })
    await checkRateLimit(tx, { scope: `otp-${input.purpose.toLowerCase()}`, subject: sha256(phone), ...OTP_RATE }, now)
    // السقف اليومي العام آخر الفحوص: الطلب المرفوض لهاتف/IP لا يستهلك من الميزانية
    const alert: SmsBudgetAlert = await reserveSmsBudget(tx, now)
    await tx.update(rateLimits).set({ windowStart: now, count: 1, updatedAt: now }).where(eq(rateLimits.key, key))
    // آخر رمز وحده صالح. الرموز المستهلكة أيضًا تمنع إعادة إرسال مبكرة.
    await tx.update(otpCodes).set({ consumedAt: now })
      .where(and(eq(otpCodes.phone, phone), eq(otpCodes.purpose, input.purpose), isNull(otpCodes.consumedAt)))
    const [created] = await tx.insert(otpCodes).values({ phone, purpose: input.purpose, userId: input.userId ?? null, codeHash: hashCode(phone, input.purpose, code), expiresAt, createdAt: now }).returning({ id: otpCodes.id })
    if (!created) throw new AppError('INTERNAL')
    return { row: created, budgetAlert: alert }
  }).catch(async (e: unknown) => {
    if (isSmsBudgetExhausted(e)) await alertSmsBudget(db, 'exhausted', now)
    throw e
  })
  if (budgetAlert) await alertSmsBudget(db, budgetAlert, now)
  try {
    const sender = await getSmsSender(db)
    // SuiviSMS بلا قالب معتمد: البوابة تولّد الرمز (4 أرقام) وتتحقق منه هي؛ نحفظ معرّف التحدّي فقط
    const gateway = sender.name === 'suivisms' && !(sender as { templateId?: string | null }).templateId && sender.sendOtp
    if (gateway) {
      const ch = await sender.sendOtp!(phone, `otp:${row!.id}`)
      await db.update(otpCodes).set({ providerRef: ch.id, codeHash: 'gateway' }).where(eq(otpCodes.id, row!.id))
    } else {
      await sendSms(db, { to: phone, text: (input.smsText ?? otpSmsText)(code), variables: { name: 'مدرسة', code } })
    }
  } catch (e) {
    // الرمز الذي لم يصل لا يبقى صالحاً
    await db.update(otpCodes).set({ consumedAt: new Date() }).where(eq(otpCodes.id, row!.id))
    if (process.env.NODE_ENV !== 'test') console.error('[otp] sms failed:', e instanceof Error ? e.message : e)
    await alertSmsFailure(db, describeSmsFailure(e), `رمز ${input.purpose}`)
    throw new AppError('SMS_SEND_FAILED')
  }
  await writeAudit(db, { actorUserId: input.userId ?? null, workspaceId: null, action: 'otp.request', entityType: 'otp', entityId: row!.id, newValue: { purpose: input.purpose, phoneTail: phone.slice(-4) }, ip: input.ip ?? null })
  return process.env.NODE_ENV === 'test' ? { phone, expiresAt, devCode: code } : { phone, expiresAt }
}

export interface VerifyOtpInput {
  phone: string
  purpose: OtpPurpose
  code: string
  userId?: string | null
}

/** يتحقّق من آخر رمز غير مستهلك وغير منتهٍ. خطأ ⇒ OTP_INVALID؛ انتهاء ⇒ OTP_EXPIRED؛ تجاوز المحاولات ⇒ OTP_TOO_MANY_ATTEMPTS */
export async function verifyOtp(db: Db, input: VerifyOtpInput): Promise<{ ok: true }> {
  assertPurpose(input.purpose)
  const phone = normalizePhone(input.phone)
  const code = normalizeDigits(input.code ?? '')
  if (code.length < 4 || code.length > 6) throw new AppError('OTP_INVALID')
  const now = new Date()
  const [row] = await db
    .select()
    .from(otpCodes)
    .where(and(eq(otpCodes.phone, phone), eq(otpCodes.purpose, input.purpose), isNull(otpCodes.consumedAt)))
    .orderBy(desc(otpCodes.createdAt))
    .limit(1)
  if (!row) throw new AppError('OTP_INVALID')
  // عند ربط التحدّي بحساب، لا يستطيع حساب آخر استهلاكه أو تعديل هاتفه به.
  if (input.userId && row.userId !== input.userId) throw new AppError('OTP_INVALID')
  if (row.expiresAt.getTime() <= now.getTime()) {
    await db.update(otpCodes).set({ consumedAt: now }).where(eq(otpCodes.id, row.id))
    throw new AppError('OTP_EXPIRED')
  }
  let match: boolean
  let exhaustedByGateway = false
  if (row.providerRef) {
    // رمز البوابة: التحقق لديها (مجاني، 3 محاولات عندها)
    const sender = await getSmsSender(db)
    if (!sender.verifyOtp) throw new AppError('OTP_INVALID')
    const v = await sender.verifyOtp(row.providerRef, code)
    match = v.ok
    exhaustedByGateway = !v.ok && (v.status === 'expired' || v.status === 'failed')
  } else {
    const expected = Buffer.from(row.codeHash, 'hex')
    const actual = Buffer.from(hashCode(phone, input.purpose, code), 'hex')
    match = code.length === 6 && expected.length === actual.length && timingSafeEqual(expected, actual)
  }
  if (!match) {
    const [failed] = await db.update(otpCodes)
      .set({
        attempts: sql`${otpCodes.attempts} + 1`,
        consumedAt: sql`case when ${otpCodes.attempts} + 1 >= ${OTP_MAX_ATTEMPTS} or ${exhaustedByGateway} then ${now.toISOString()}::timestamptz else null end`
      })
      .where(and(eq(otpCodes.id, row.id), isNull(otpCodes.consumedAt), lt(otpCodes.attempts, OTP_MAX_ATTEMPTS)))
      .returning({ attempts: otpCodes.attempts })
    if (!failed) throw new AppError('OTP_INVALID')
    const exhausted = failed.attempts >= OTP_MAX_ATTEMPTS || exhaustedByGateway
    await writeAudit(db, { actorUserId: input.userId ?? row.userId ?? null, workspaceId: null, action: 'otp.verify', entityType: 'otp', entityId: row.id, newValue: { purpose: input.purpose, ok: false, attempts: failed.attempts, exhausted } })
    throw new AppError(exhausted ? 'OTP_TOO_MANY_ATTEMPTS' : 'OTP_INVALID')
  }
  const consumed = await db.update(otpCodes).set({ consumedAt: now })
    .where(and(eq(otpCodes.id, row.id), isNull(otpCodes.consumedAt), lt(otpCodes.attempts, OTP_MAX_ATTEMPTS), gt(otpCodes.expiresAt, now)))
    .returning({ id: otpCodes.id })
  if (!consumed.length) throw new AppError('OTP_INVALID')
  const userId = input.userId ?? row.userId ?? null
  if (input.purpose === 'REGISTER' && userId) {
    assertUuid(userId, 'VALIDATION')
    // الرقم الموثَّق لحساب واحد: قفل على الرقم ثم فحص ثم كتابة. مؤكَّد لحساب آخر ⇒ PHONE_TAKEN ولا يتغيّر الملف.
    try {
      await claimVerifiedPhone(db, { userId, phone, at: now })
      // دورة حُجزت لهذا الرقم في نقطة بيع (لا حساب له يومها): تُفعَّل الآن (لا يرمي)
      await import('./points-of-sale.service').then((m) => m.activateReservedPosCodes(db, userId, phone))
    } catch (e) {
      if (e instanceof AppError && e.code === 'PHONE_TAKEN') await writeAudit(db, { actorUserId: userId, workspaceId: null, action: 'otp.verify', entityType: 'otp', entityId: row.id, newValue: { purpose: input.purpose, ok: false, phoneTaken: true } })
      throw e
    }
  }
  await writeAudit(db, { actorUserId: userId, workspaceId: null, action: 'otp.verify', entityType: 'otp', entityId: row.id, newValue: { purpose: input.purpose, ok: true } })
  return { ok: true }
}

/** هل أكّد المستخدم هاتفه؟ (مع الهاتف المؤكَّد إن وُجد) */
export async function isPhoneVerified(db: Db, userId: string): Promise<{ verified: boolean; phone: string | null }> {
  assertUuid(userId, 'VALIDATION')
  const [p] = await db.select({ phone: profiles.phone, at: profiles.phoneVerifiedAt }).from(profiles).where(eq(profiles.userId, userId)).limit(1)
  return { verified: Boolean(p?.at), phone: p?.phone ?? null }
}

/** حذف الرموز القديمة (للصيانة) */
export async function purgeOtpCodes(db: Db, olderThan: Date): Promise<number> {
  const rows = await db.delete(otpCodes).where(lt(otpCodes.expiresAt, olderThan)).returning({ id: otpCodes.id })
  return rows.length
}
