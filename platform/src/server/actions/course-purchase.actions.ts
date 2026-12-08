'use server'

import { revalidatePath } from 'next/cache'
import { cookies, headers } from 'next/headers'
import { z } from 'zod'
import { requireRole } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { failValidation, runAction, type ActionResult } from '@/server/lib/action-result'
import { checkRateLimit } from '@/server/lib/rate-limit'
import { courseQuote, placeCourseOrder, placeDigitalCourseOrder, type CourseQuote, type PlacedCourseOrder, type PlacedDigitalOrder } from '@/server/services/course-purchase.service'
import { assertCompat, linkCompatToOrder } from '@/server/services/device-compat.service'
import { courseCommunesForWilaya, type CourseCommuneLookup } from '@/server/services/delivery-communes.service'
import { LANDING_COOKIE, attributionFromCookie } from '@/server/services/landing.service'

/**
 * شراء «الدورة مع كتابها»: المتصفح يرسل courseId وبيانات الاستلام فقط —
 * الكتاب والسعر والتوصيل والمخزون والتلميذ يحدّدها الخادم.
 */
export async function placeCourseOrderAction(input: { courseId: string; phone: string; wilayaId: string; commune?: string | null; address: string; deliveryType?: 'HOME' | 'DESK' | null; note?: string | null; otpCode?: string | null; payNow?: boolean; useCredit?: boolean }): Promise<ActionResult<PlacedCourseOrder>> {
  const parsed = z
    .object({
      courseId: z.string().uuid(),
      phone: z.string().trim().min(9, 'أدخل هاتف الاستلام').max(20),
      wilayaId: z.string().uuid('اختر الولاية'),
      commune: z.string().trim().max(120).nullish(),
      address: z.string().trim().min(3, 'أدخل العنوان').max(400),
      deliveryType: z.enum(['HOME', 'DESK']).nullish(),
      note: z.string().trim().max(300).nullish(),
      otpCode: z.string().trim().max(8).nullish(),
      payNow: z.boolean().optional(),
      useCredit: z.boolean().optional()
    })
    .strict()
    .safeParse(input)
  if (!parsed.success) return failValidation(parsed.error)
  const result = await runAction(async () => {
    const actor = await requireRole('STUDENT')
    const db = await getDb()
    await checkRateLimit(db, { scope: 'course-order', subject: actor.userId, limit: 10, windowSeconds: 3600 })
    // صفحة الهبوط التي جاء منها (كعكة 30 يومًا، يُتحقّق من وجود الصفحة)
    const attribution = await attributionFromCookie(db, (await cookies()).get(LANDING_COOKIE)?.value)
    // فحص توافق الجهاز إجباري قبل أي طلب (الفيديو التجريبي المحمي)
    const userAgent = (await headers()).get('user-agent') ?? 'unknown'
    await assertCompat(db, actor, userAgent)
    const placed = await placeCourseOrder(db, actor, { ...parsed.data, attribution })
    await linkCompatToOrder(db, actor, userAgent, placed.id).catch(() => {})
    return placed
  })
  if (result.ok) {
    revalidatePath('/student/courses/orders')
    revalidatePath('/admin/store')
  }
  return result
}

/**
 * شراء النسخة الرقمية (دون كتاب): المتصفح يرسل courseId وتأكيد «فهمت أنها دون كتاب» فقط —
 * السعر والدورة يحدّدهما الخادم، والجواب رابط صفحة SATIM.
 */
export async function placeDigitalCourseOrderAction(input: { courseId: string; acceptNoBook: boolean; useCredit?: boolean }): Promise<ActionResult<PlacedDigitalOrder>> {
  const parsed = z.object({ courseId: z.string().uuid(), acceptNoBook: z.boolean(), useCredit: z.boolean().optional() }).strict().safeParse(input)
  if (!parsed.success) return failValidation(parsed.error)
  const result = await runAction(async () => {
    const actor = await requireRole('STUDENT')
    const db = await getDb()
    await checkRateLimit(db, { scope: 'course-order', subject: actor.userId, limit: 10, windowSeconds: 3600 })
    const attribution = await attributionFromCookie(db, (await cookies()).get(LANDING_COOKIE)?.value)
    const userAgent = (await headers()).get('user-agent') ?? 'unknown'
    await assertCompat(db, actor, userAgent)
    const placed = await placeDigitalCourseOrder(db, actor, { ...parsed.data, attribution })
    await linkCompatToOrder(db, actor, userAgent, placed.id).catch(() => {})
    return placed
  })
  if (result.ok) {
    revalidatePath('/student/courses/orders')
    revalidatePath('/admin/store')
  }
  return result
}

/** سعر الدورة + التوصيل + الإجمالي كما يحسبه الخادم (للاستمارة قبل التأكيد). مشترك النسخة الرقمية يرى «الفرق» فقط. */
export async function courseQuoteAction(courseId: string, wilayaId: string | null, deliveryType: 'HOME' | 'DESK', online = false): Promise<ActionResult<CourseQuote | null>> {
  const parsed = z.object({ courseId: z.string().uuid(), wilayaId: z.string().uuid().nullable(), deliveryType: z.enum(['HOME', 'DESK']), online: z.boolean() }).safeParse({ courseId, wilayaId: wilayaId || null, deliveryType, online })
  if (!parsed.success) return failValidation(parsed.error)
  return runAction(async () => {
    const actor = await requireRole('STUDENT')
    return courseQuote(await getDb(), parsed.data.courseId, parsed.data.wilayaId, parsed.data.deliveryType, actor, { online: parsed.data.online })
  })
}

/** بلديات الولاية للطلب: أسماء وخيار المكتب فقط، بلا بيانات اعتماد الناقل. */
export async function courseCommunesAction(wilayaId: string): Promise<ActionResult<CourseCommuneLookup>> {
  const parsed = z.string().uuid('اختر الولاية').safeParse(wilayaId)
  if (!parsed.success) return failValidation(parsed.error)
  return runAction(async () => {
    const actor = await requireRole('STUDENT', 'SUPER_ADMIN')
    const db = await getDb()
    await checkRateLimit(db, { scope: 'course-communes', subject: actor.userId, limit: 120, windowSeconds: 600 })
    return courseCommunesForWilaya(db, parsed.data)
  })
}
