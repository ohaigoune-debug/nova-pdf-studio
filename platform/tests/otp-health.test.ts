/**
 * صحة رمز التحقق (19 ديسمبر 2026): كم محاولة نجحت، حسب المتعامل، ومن طلب الرمز ولم ينجح.
 */
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DatabaseHandle } from '@/server/db/connect'
import { profiles, users } from '@/server/db/schema'
import type { Actor } from '@/server/lib/actor'
import { AppError } from '@/server/lib/errors'
import { setSmsSenderForTests } from '@/server/lib/sms'
import { normalizeOtpHealthWindow, operatorOf, otpHealth } from '@/server/services/otp-health.service'
import { requestOtp, verifyOtp } from '@/server/services/otp.service'
import { makeAdmin, makeStudent, setupDb } from './helpers'

let h: DatabaseHandle
let admin: Actor
let student: Actor
let failNext = false
const now = new Date()
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000)

beforeAll(async () => {
  h = await setupDb()
  admin = await makeAdmin(h.db)
  student = await makeStudent(h.db, 'تلميذ ينتظر الرمز')
  setSmsSenderForTests({
    name: 'memory',
    send: async () => {
      if (failNext) throw new Error('provider down')
    }
  })

  // أوريدو: طلب ونجح
  const ok = await requestOtp(h.db, { phone: '0550000001', purpose: 'ORDER' }, minutesAgo(3))
  await verifyOtp(h.db, { phone: '0550000001', purpose: 'ORDER', code: ok.devCode! })
  // موبيليس: طلب قبل 20 دقيقة ولم يُدخل شيئًا (له حساب)
  await requestOtp(h.db, { phone: '0660000002', purpose: 'REGISTER', userId: student.userId }, minutesAgo(20))
  // جازي: المزوّد رفض الإرسال قبل نصف ساعة
  failNext = true
  await expect(requestOtp(h.db, { phone: '0770000003', purpose: 'ORDER' }, minutesAgo(30))).rejects.toMatchObject({ code: 'SMS_SEND_FAILED' })
  failNext = false
  // جازي: طلب، أدخل رمزًا خاطئًا، ثم أعاد الطلب (الرمز الأول ربما وصل متأخرًا)
  const first = await requestOtp(h.db, { phone: '0770000004', purpose: 'ORDER' }, minutesAgo(4))
  await expect(verifyOtp(h.db, { phone: '0770000004', purpose: 'ORDER', code: first.devCode === '111111' ? '222222' : '111111' })).rejects.toMatchObject({ code: 'OTP_INVALID' })
  await requestOtp(h.db, { phone: '0770000004', purpose: 'ORDER' }, minutesAgo(2))
  // موبيليس: طلب التسجيل قبل ساعة ولم يُدخل الرمز، ثم تأكّد هاتفه بطريق آخر (مركز الاتصال)
  const other = await makeStudent(h.db, 'تأكّد بالاتصال')
  await requestOtp(h.db, { phone: '0660000005', purpose: 'REGISTER', userId: other.userId }, minutesAgo(60))
  await h.db.update(profiles).set({ phone: '0660000005', phoneVerifiedAt: minutesAgo(40) }).where(eq(profiles.userId, other.userId))
})

afterAll(async () => {
  setSmsSenderForTests(null)
  await h.close()
})

describe('صحة رمز التحقق', () => {
  it('المتعامل من بادئة الرقم، والمدة غير المسموحة تعود إلى 24 ساعة', () => {
    expect(operatorOf('0550000001')).toBe('OOREDOO')
    expect(operatorOf('0660000002')).toBe('MOBILIS')
    expect(operatorOf('0770000003')).toBe('DJEZZY')
    expect(normalizeOtpHealthWindow(5)).toBe(24)
    expect(normalizeOtpHealthWindow(Number('x'))).toBe(24)
    expect(normalizeOtpHealthWindow(168)).toBe(168)
  })

  it('الأعداد: المحاولات والنجاح حسب المتعامل والغرض، وما رفضه المزوّد', async () => {
    const r = await otpHealth(h.db, admin, { now })
    expect(r.total).toEqual({ sessions: 5, verified: 2, rate: 40 })
    expect(Object.fromEntries(r.byOperator.map((o) => [o.operator, [o.sessions, o.verified]]))).toEqual({ OOREDOO: [1, 1], MOBILIS: [2, 1], DJEZZY: [2, 0] })
    expect(Object.fromEntries(r.byPurpose.map((p) => [p.purpose, [p.sessions, p.verified]]))).toEqual({ ORDER: [3, 1], REGISTER: [2, 1] })
    expect(r.codes).toBe(6)
    expect(r.sendFailures).toBe(1)
    expect(r.retriedWithWrongCode).toBe(1)
  })

  it('العالقون: من مرّت عشر دقائق على آخر طلب له ولم ينجح، الأحدث أولًا، مع اسمه إن كان له حساب', async () => {
    const r = await otpHealth(h.db, admin, { now })
    expect(r.stuckTotal).toBe(2)
    expect(r.stuck.map((s) => s.phone)).toEqual(['0660000002', '0770000003'])
    expect(r.stuck[0]).toMatchObject({ purpose: 'REGISTER', operator: 'MOBILIS', requests: 1, wrongAttempts: 0, sendFailed: false, userId: student.userId, fullName: 'تلميذ ينتظر الرمز' })
    expect(r.stuck[1]).toMatchObject({ purpose: 'ORDER', operator: 'DJEZZY', sendFailed: true, userId: null, fullName: null })
    // من ما زال داخل العشر دقائق ليس عالقًا بعد، ومن تأكّد هاتفه بطريق آخر ليس عالقًا
    expect(r.stuck.some((s) => s.phone === '0770000004')).toBe(false)
    expect(r.stuck.some((s) => s.phone === '0660000005')).toBe(false)
  })

  it('لا شيء خارج المدة', async () => {
    const r = await otpHealth(h.db, admin, { now: new Date(now.getTime() + 30 * 24 * 3_600_000) })
    expect(r.total).toEqual({ sessions: 0, verified: 0, rate: null })
    expect(r.stuck).toEqual([])
  })

  it('للمشرف العام والمدير التنفيذي فقط', async () => {
    await expect(otpHealth(h.db, student, { now })).rejects.toSatisfy((e) => e instanceof AppError && e.code === 'FORBIDDEN')
    const exec = await makeStudent(h.db, 'مدير تنفيذي')
    await h.db.update(users).set({ role: 'EXECUTIVE' }).where(eq(users.id, exec.userId))
    const r = await otpHealth(h.db, { ...exec, role: 'EXECUTIVE' }, { now })
    expect(r.total.sessions).toBe(5)
  })
})
