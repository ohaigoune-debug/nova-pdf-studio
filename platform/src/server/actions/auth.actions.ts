'use server'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { revokeSessionById } from '@/server/auth/session'
import { clearSessionCookie, currentSessionToken, homeFor, requestMeta, requireActor, setSessionCookie } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import type { UserRole } from '@/server/db/schema/enums'
import { fail, failValidation, runAction, type ActionResult } from '@/server/lib/action-result'
import { sha256 } from '@/server/lib/codes'
import { readPendingCode } from '@/server/lib/pending-code'
import { safeNextPath } from '@/server/lib/safe-next'
import { RATE_LIMITS, checkRateLimit, checkRegisterLimits, resetRateLimit } from '@/server/lib/rate-limit'
import { deleteOwnAccount } from '@/server/services/account-deletion.service'
import { changePassword, login, loginIdentity, logout, registerStudent, requestPasswordReset, resetPassword } from '@/server/services/auth.service'
import { redeemEnrollmentCode } from '@/server/services/enrollment.service'
import { attachReferralForNewAccount, checkCodeForSignup } from '@/server/services/referrals.service'
import { setFirstPassword } from '@/server/services/temp-login.service'
import { streamFitsLevel } from '@/server/services/reference.service'
import { REF_COOKIE } from '@/lib/referral'
import type { Actor } from '@/server/lib/actor'
import { LANDING_COOKIE, landingResumeFor } from '@/server/services/landing.service'

const loginSchema = z.object({
  // البريد أو رقم الهاتف
  email: z.string().trim().min(3, 'أدخل بريدك أو رقم هاتفك').max(254),
  password: z.string().min(1, 'أدخل كلمة السر'),
  next: z.string().optional()
})

export async function loginAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const parsed = loginSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return failValidation(parsed.error)
  const db = await getDb()
  const meta = await requestMeta()
  const result = await runAction(async () => {
    // قفل الهوية: بالرقم الموحَّد لمن يدخل بهاتفه، وبالبريد لغيره — بالحدّ نفسه
    const identity = loginIdentity(parsed.data.email)
    await checkRateLimit(db, { scope: 'login-ip', subject: meta.ip ?? 'unknown', ...RATE_LIMITS.loginIp })
    await checkRateLimit(db, { ...identity, ...(identity.scope === 'login-phone' ? RATE_LIMITS.loginPhone : RATE_LIMITS.loginEmail) })
    const r = await login(db, { email: parsed.data.email, password: parsed.data.password }, meta)
    // الرقم المشترك بين حسابات لا يُصفَّر عدّاده بدخول أحدها (انظر login)
    if (!r.sharedIdentity) await resetRateLimit(db, identity.scope, identity.subject)
    await setSessionCookie(r.session.token, r.session.expiresAt)
    return r.role as UserRole
  })
  if (!result.ok) return result
  const next = safeNextPath(parsed.data.next) ?? homeFor(result.data)
  redirect(next)
}

const DZ_MOBILE = /^0[5-7]\d{8}$/
const dzPhone = (msg: string) =>
  z
    .string()
    .trim()
    .transform((v) => v.replace(/[\s\-().]/g, '').replace(/^\+?213/, '0'))
    .refine((v) => DZ_MOBILE.test(v), msg)

/**
 * التسجيل (قرار المالك 2026-10-24): الهاتف وهاتف الولي إلزاميان (رقم جزائري حقيقي 05/06/07)،
 * والمستوى إلزامي، والشعبة إلزامية للثانوي — لا يُطلب بعدها كتاب لشعبة أخرى.
 * البريد اختياري (قرار المالك 2026-11-10): الحقل الفارغ = لا بريد، ويُفحص شكله حين يُكتب فقط.
 */
const registerSchema = z
  .object({
    fullName: z.string().trim().min(3, 'أدخل الاسم الكامل'),
    email: z.string().trim().pipe(z.union([z.literal(''), z.string().email('أدخل بريداً صحيحاً').max(254)])).optional(),
    phone: dzPhone('أدخل رقم هاتفك (05 / 06 / 07 — 10 أرقام)'),
    guardianPhone: dzPhone('أدخل رقم هاتف الولي (05 / 06 / 07 — 10 أرقام)'),
    // فارغة في التسجيل دون كلمة سر (زائر صفحة الهبوط): يُولَّد رمز دخول مؤقت
    password: z.string().optional(),
    passwordless: z.literal('1').optional(),
    wilayaId: z.string().uuid('اختر الولاية'),
    levelId: z.string().uuid('اختر المستوى'),
    streamId: z.string().uuid().optional().or(z.literal('')),
    // الصفحة التي جاء منها (رابط دورة من رسائل فيسبوك/إنستغرام): يعود إليها بعد إنشاء الحساب
    next: z.string().max(500).optional(),
  })
  .superRefine((v, ctx) => {
    if (!v.passwordless && (v.password ?? '').length < 8) ctx.addIssue({ code: 'custom', path: ['password'], message: 'كلمة السر 8 أحرف على الأقل' })
  })

export async function registerAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const parsed = registerSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return failValidation(parsed.error)
  const db = await getDb()
  const meta = await requestMeta()
  const d = parsed.data
  // شعبة ليست من شعب السنة المختارة (صفحة قديمة أو طلب مصنوع): يُرفض برسالة على الحقل نفسه
  if (d.levelId && d.streamId && !(await streamFitsLevel(db, d.levelId, d.streamId))) return fail('VALIDATION', { streamId: 'اختر شعبة من شعب سنتك' })
  const result = await runAction(async () => {
    await checkRegisterLimits(db, { ip: meta.ip, phoneKey: sha256(d.phone) })
    // المسوّق رابط لا كود (قرار المالك 11 ديسمبر 2026): النسبة من كعكة رابطه (/r/…) وحدها، ولا تمنع التسجيل أبدًا
    const linkCode = (await cookies()).get(REF_COOKIE)?.value
    const ref = linkCode ? await checkCodeForSignup(db, linkCode, d.phone).catch(() => null) : null
    const r = await registerStudent(
      db,
      {
        email: d.email || null,
        password: d.password ?? '',
        passwordless: d.passwordless === '1',
        fullName: d.fullName,
        phone: d.phone,
        guardianPhone: d.guardianPhone,
        wilayaId: d.wilayaId || null,
        levelId: d.levelId || null,
        streamId: d.streamId || null
      },
      meta
    )
    await setSessionCookie(r.session.token, r.session.expiresAt)
    if (ref) {
      await attachReferralForNewAccount(db, r.userId, ref.code, 'LINK').catch(() => null)
    }
    return r
  })
  if (!result.ok) return result
  // جاء من صفحة هبوط (إعلان): إلى استمارة طلب دورته مباشرة — بوابة تأكيد الهاتف تظهر هناك أولًا ثم الاستمارة
  const resume = await landingResumeFor(db, { userId: result.data.userId, studentId: result.data.studentId, role: 'STUDENT' } as Actor, (await cookies()).get(LANDING_COOKIE)?.value).catch(() => null)
  // تأكيد الهاتف بعد التسجيل مباشرة (رمز SMS أو مكالمة فائتة مجانية): الحسابات الجديدة لا تدخل قبله
  // كتب كوده قبل أن يكون له حساب ⇒ صفحة الكود مباشرة والكود مكتوب (21 نوفمبر 2026)
  if (await readPendingCode()) redirect('/student/code')
  redirect(resume?.href ?? safeNextPath(d.next) ?? '/student?verify=1')
}

export async function logoutAction(): Promise<void> {
  const token = await currentSessionToken()
  if (token) await logout(await getDb(), token)
  await clearSessionCookie()
  redirect('/login')
}

const activateSchema = z.object({ code: z.string().trim().min(6, 'أدخل الكود كاملاً') })

export async function activateCodeAction(_prev: ActionResult<{ groupName: string }> | null, formData: FormData): Promise<ActionResult<{ groupName: string }>> {
  const parsed = activateSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return failValidation(parsed.error)
  const db = await getDb()
  return runAction(async () => {
    const actor = await requireActor()
    await checkRateLimit(db, { scope: 'activate-code', subject: actor.userId, ...RATE_LIMITS.activateCode })
    const r = await redeemEnrollmentCode(db, actor, parsed.data.code)
    return { groupName: r.groupName }
  })
}

const forgotSchema = z.object({ email: z.string().trim().email('أدخل بريداً صحيحاً') })

/** لا يكشف وجود الحساب: النتيجة واحدة في كل الحالات (عدا تجاوز الحد) */
export async function forgotPasswordAction(_prev: ActionResult<{ done: true }> | null, formData: FormData): Promise<ActionResult<{ done: true }>> {
  const parsed = forgotSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return failValidation(parsed.error)
  const db = await getDb()
  const meta = await requestMeta()
  return runAction(async () => {
    await checkRateLimit(db, { scope: 'reset-ip', subject: meta.ip ?? 'unknown', ...RATE_LIMITS.passwordResetIp })
    await checkRateLimit(db, { scope: 'reset-email', subject: sha256(parsed.data.email.toLowerCase()), ...RATE_LIMITS.passwordReset })
    await requestPasswordReset(db, parsed.data.email, meta)
    return { done: true as const }
  })
}

const resetSchema = z
  .object({ token: z.string().min(20), password: z.string().min(8, 'كلمة السر 8 أحرف على الأقل'), confirm: z.string() })
  .refine((d) => d.password === d.confirm, { path: ['confirm'], message: 'كلمتا السر غير متطابقتين' })

export async function resetPasswordAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const parsed = resetSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return failValidation(parsed.error)
  const db = await getDb()
  const result = await runAction(async () => {
    await resetPassword(db, parsed.data.token, parsed.data.password)
    return undefined
  })
  if (!result.ok) return result
  await clearSessionCookie()
  redirect('/login?reset=1')
}

const changeSchema = z
  .object({ current: z.string().min(1, 'أدخل كلمة السر الحالية'), password: z.string().min(8, 'كلمة السر 8 أحرف على الأقل'), confirm: z.string() })
  .refine((d) => d.password === d.confirm, { path: ['confirm'], message: 'كلمتا السر غير متطابقتين' })

/** تغيير كلمة السر من داخل الحساب — لمن يعرف كلمته الحالية ولا ينتظر بريداً */
export async function changePasswordAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const parsed = changeSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return failValidation(parsed.error)
  const db = await getDb()
  const result = await runAction(async () => {
    const actor = await requireActor()
    // نفس حدّ محاولات الدخول: الحقل يقبل كلمة السر الحالية، فلا يُترك للتخمين
    await checkRateLimit(db, { scope: 'password-change', subject: actor.userId, ...RATE_LIMITS.loginEmail })
    await changePassword(db, actor.userId, parsed.data.current, parsed.data.password)
    return undefined
  })
  if (!result.ok) return result
  await clearSessionCookie()
  redirect('/login?reset=1')
}

const firstPasswordSchema = z
  .object({ password: z.string().min(8, 'كلمة السر 8 أحرف على الأقل'), confirm: z.string(), next: z.string().optional() })
  .refine((d) => d.password === d.confirm, { path: ['confirm'], message: 'كلمتا السر غير متطابقتين' })

/**
 * أول كلمة سر لمن سجّل دون كلمة سر (رمز دخول مؤقت): لا يُطلب الرمز القديم، والجلسة الحالية تبقى
 * (الجلسات الأخرى تُغلق). يعود إلى الصفحة التي جاء منها.
 */
export async function setFirstPasswordAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const parsed = firstPasswordSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return failValidation(parsed.error)
  const db = await getDb()
  const result = await runAction(async () => {
    const actor = await requireActor()
    await setFirstPassword(db, { userId: actor.userId, password: parsed.data.password, keepToken: await currentSessionToken() })
    return undefined
  })
  if (!result.ok) return result
  redirect(safeNextPath(parsed.data.next) ?? '/student')
}

const deleteSchema = z.object({
  password: z.string().min(1, 'أدخل كلمة السر'),
  understood: z.literal('on', { errorMap: () => ({ message: 'أكّد أنك تفهم أن الحذف نهائي' }) })
})

/** حذف التلميذ حسابه بنفسه — بكلمة السر وتأكيد صريح */
export async function deleteAccountAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const parsed = deleteSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return failValidation(parsed.error)
  const db = await getDb()
  const result = await runAction(async () => {
    const actor = await requireActor()
    await checkRateLimit(db, { scope: 'account-delete', subject: actor.userId, ...RATE_LIMITS.loginEmail })
    await deleteOwnAccount(db, actor.userId, parsed.data.password)
    return undefined
  })
  if (!result.ok) return result
  await clearSessionCookie()
  redirect('/delete-account?done=1')
}

export async function revokeDeviceAction(sessionId: string): Promise<ActionResult> {
  const db = await getDb()
  return runAction(async () => {
    const actor = await requireActor()
    await revokeSessionById(db, actor.userId, sessionId)
    return undefined
  })
}
