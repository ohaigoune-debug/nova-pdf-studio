import { createHash, createHmac, randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DatabaseHandle } from '@/server/db/connect'
import { orders, profiles, supportTickets } from '@/server/db/schema'
import type { Actor } from '@/server/lib/actor'
import { verifyAgentRequest } from '@/server/lib/agent-hmac'
import { confirmVerifyToken, consumeNonce, createVerifyLink, grantFor, maskPhone, peekVerifyToken, revokeGrants, runPublicTool, runStudentTool } from '@/server/services/agent-gateway.service'
import { resolveCodes } from '@/server/services/taxonomy.service'
import { seedCurriculum } from '@/server/db/seed-curriculum'
import { createCourse, enrollStudent } from '@/server/services/courses.service'
import { makeAdmin, makeStudent, makeTeacher, publishLegacyCourse, setupDb, uniq, workspaceIdOfTeacher } from './helpers'

let h: DatabaseHandle
let admin: Actor
let amine: Actor
let other: Actor
let courseSlug: string
const BASE = 'https://madrasadz.com'
const tokenOf = (url: string) => url.split('/agent-verify/')[1]!

beforeAll(async () => {
  h = await setupDb()
  await seedCurriculum(h.db)
  admin = await makeAdmin(h.db)
  amine = await makeStudent(h.db, 'أمين بن علي')
  other = await makeStudent(h.db, 'تلميذ آخر')
  await h.db.update(profiles).set({ phone: '0661234567' }).where(eq(profiles.userId, amine.userId))
  const teacher = await makeTeacher(h.db, admin, 'أستاذ')
  const workspaceId = await workspaceIdOfTeacher(h.db, teacher)
  const ids = await resolveCodes(h.db, { level: '3AS', stream: 'SCI', subject: 'ARABIC' })
  const course = await createCourse(h.db, admin, { title: 'دورة اللغة العربية 2027', description: 'دروس وملخصات', workspaceId, levelId: ids.levelId, subjectId: ids.subjectId, streamIds: [ids.streamId!], season: '2026/2027', priceDzd: 6900, accessEndsOn: '2027-06-30', termsText: '## شروط', status: 'DRAFT' })
  await publishLegacyCourse(h.db, course.id)
  courseSlug = course.slug
  await enrollStudent(h.db, admin, { courseId: course.id, studentId: amine.studentId!, source: 'MANUAL', expiresAt: new Date('2027-06-30T23:00:00Z') })
  await h.db.insert(orders).values({ number: 'MD-AMINE-1', userId: amine.userId, status: 'SHIPPED', customerName: 'أمين', phone: '0661234567', subtotalDzd: 6900, totalDzd: 6900, deliveryTrackingId: 'ECO1' })
  await h.db.insert(orders).values({ number: 'MD-OTHER-1', userId: other.userId, status: 'PENDING', customerName: 'آخر', phone: '0770000001', subtotalDzd: 2500, totalDzd: 2500 })
})

afterAll(async () => {
  await h.close()
})

async function verified(conv: string, who: Actor) {
  const link = await createVerifyLink(h.db, { conversationRef: conv, channel: 'facebook', baseUrl: BASE })
  await confirmVerifyToken(h.db, who, tokenOf(link.verifyUrl))
}

describe('التحقق من الهوية برابط المنصة', () => {
  it('رابط ⇒ تأكيد التلميذ ⇒ منحة لهذه المحادثة فقط', async () => {
    const link = await createVerifyLink(h.db, { conversationRef: 'fb:conv-1', channel: 'facebook', baseUrl: BASE })
    expect(link.verifyUrl).toMatch(/^https:\/\/madrasadz\.com\/agent-verify\/[\w-]{43}$/)
    expect(await grantFor(h.db, 'fb:conv-1')).toBeNull()
    expect((await peekVerifyToken(h.db, tokenOf(link.verifyUrl))).valid).toBe(true)
    await confirmVerifyToken(h.db, amine, tokenOf(link.verifyUrl))
    expect((await grantFor(h.db, 'fb:conv-1'))?.studentId).toBe(amine.studentId)
    expect(await grantFor(h.db, 'fb:conv-2')).toBeNull()
  })
  it('الرابط يُستعمل مرة واحدة، وينتهي بعد 15 دقيقة', async () => {
    const link = await createVerifyLink(h.db, { conversationRef: 'fb:conv-3', channel: 'facebook', baseUrl: BASE })
    await confirmVerifyToken(h.db, amine, tokenOf(link.verifyUrl))
    await expect(confirmVerifyToken(h.db, other, tokenOf(link.verifyUrl))).rejects.toThrow()
    const old = await createVerifyLink(h.db, { conversationRef: 'fb:conv-4', channel: 'facebook', baseUrl: BASE }, new Date(Date.now() - 16 * 60_000))
    await expect(confirmVerifyToken(h.db, amine, tokenOf(old.verifyUrl))).rejects.toThrow()
  })
  it('المنحة تنتهي بعد 30 دقيقة، والسحب يلغيها', async () => {
    await verified('fb:conv-5', amine)
    expect(await grantFor(h.db, 'fb:conv-5', new Date(Date.now() + 31 * 60_000))).toBeNull()
    await revokeGrants(h.db, 'fb:conv-5')
    expect(await grantFor(h.db, 'fb:conv-5')).toBeNull()
  })
  it('غير التلميذ لا يؤكد', async () => {
    const link = await createVerifyLink(h.db, { conversationRef: 'fb:conv-6', channel: 'facebook', baseUrl: BASE })
    await expect(confirmVerifyToken(h.db, admin, tokenOf(link.verifyUrl))).rejects.toThrow()
  })
})

describe('بيانات التلميذ المتحقَّق منه فقط', () => {
  it('الملف الشخصي: الاسم الأول والهاتف مقنَّعًا', async () => {
    const p = (await runStudentTool(h.db, 'get_student_profile', amine.studentId!, {})) as Record<string, unknown>
    expect(p.firstName).toBe('أمين')
    expect(p.phone).toBe('06•••••567')
    expect(JSON.stringify(p)).not.toContain('0661234567')
  })
  it('الاشتراك الحقيقي من التسجيل في الدورة', async () => {
    const s = (await runStudentTool(h.db, 'get_student_subscription', amine.studentId!, {})) as Record<string, unknown>
    expect(s.status).toBe('ACTIVE')
    expect(s.endsAt).toBe('2027-06-30T23:00:00.000Z')
    expect((await runStudentTool(h.db, 'get_student_subscription', other.studentId!, {})) as Record<string, unknown>).toMatchObject({ status: 'NONE' })
  })
  it('طلبه فقط: طلب تلميذ آخر غير موجود بالنسبة له', async () => {
    const o = (await runStudentTool(h.db, 'get_order_status', amine.studentId!, { orderRef: 'md-amine-1' })) as Record<string, unknown>
    expect(o).toMatchObject({ ref: 'MD-AMINE-1', status: 'SHIPPED', paymentStatus: 'COD_PENDING', deliveryStatus: 'عند شركة التوصيل' })
    await expect(runStudentTool(h.db, 'get_order_status', amine.studentId!, { orderRef: 'MD-OTHER-1' })).rejects.toThrow()
  })
  it('فتح تذكرة دعم حقيقية باسمه', async () => {
    const r = (await runStudentTool(h.db, 'create_support_ticket', amine.studentId!, { kind: 'VIDEO', priority: 'HIGH', description: 'الفيديو يظهر شاشة سوداء على آيفون', diagnosticSteps: ['تحقق من اختبار التوافق'], conversationSummary: 'سأل عن الفيديو' })) as { ticketId: string }
    const [t] = await h.db.select().from(supportTickets).where(eq(supportTickets.id, r.ticketId))
    expect(t).toMatchObject({ userId: amine.userId, kind: 'TECHNICAL' })
  })
  it('الحالة الحسابية وقيد الجهاز وبرنامج المراجعة', async () => {
    expect(await runStudentTool(h.db, 'check_account_status', amine.studentId!, {})).toMatchObject({ blocked: false })
    expect(await runStudentTool(h.db, 'check_subscription_access', amine.studentId!, { courseSlug })).toMatchObject({ allowed: true })
    expect(await runStudentTool(h.db, 'check_subscription_access', other.studentId!, { courseSlug })).toMatchObject({ allowed: false })
    const plan = (await runStudentTool(h.db, 'generate_revision_plan', amine.studentId!, { horizon: 'week', minutesPerDay: 90 })) as { items: unknown[] }
    expect(plan.items.length).toBeGreaterThanOrEqual(7)
  })
})

describe('الأدوات العامة من الكتالوج الحي', () => {
  it('السعر الحقيقي للدورة المنشورة', async () => {
    const r = (await runPublicTool(h.db, 'get_course_price', { slug: courseSlug }, BASE)) as { offers: { amountDzd: number; source: string }[] }
    expect(r.offers[0]).toMatchObject({ amountDzd: 6900, source: 'live' })
  })
  it('رابط الطلب الرسمي على المنصة', async () => {
    const r = (await runPublicTool(h.db, 'generate_checkout_link', { slug: courseSlug }, BASE)) as { url: string }
    expect(r.url.startsWith('https://madrasadz.com/')).toBe(true)
  })
  it('دورة غير موجودة', async () => {
    await expect(runPublicTool(h.db, 'get_course_price', { slug: 'x' }, BASE)).rejects.toThrow()
  })
})

describe('التوقيع ومنع الإعادة', () => {
  // نسخة من خوارزمية apps/nova-agent/src/platform/hmac.ts (signRequest)
  const sign = (key: string, method: string, path: string, body: string, now: number) => {
    const ts = String(now)
    const nonce = randomUUID()
    const canon = `${ts}\n${nonce}\n${method}\n${path}\n${createHash('sha256').update(body).digest('hex')}`
    return new Headers({ 'x-nova-ts': ts, 'x-nova-nonce': nonce, 'x-nova-signature': createHmac('sha256', key).update(canon).digest('hex') })
  }
  const KEY = 'k'.repeat(40)
  it('توقيع Nova Agent يُقبل؛ المعدَّل والقديم يُرفضان', () => {
    const now = Date.now()
    const h1 = sign(KEY, 'POST', '/api/v1/agent/get_course_price', '{"a":1}', now)
    expect(verifyAgentRequest(KEY, h1, 'POST', '/api/v1/agent/get_course_price', '{"a":1}', now).ok).toBe(true)
    expect(verifyAgentRequest(KEY, h1, 'POST', '/api/v1/agent/get_course_price', '{"a":2}', now)).toMatchObject({ reason: 'BAD_SIGNATURE' })
    expect(verifyAgentRequest(KEY, h1, 'POST', '/api/v1/agent/get_student_orders', '{"a":1}', now)).toMatchObject({ reason: 'BAD_SIGNATURE' })
    expect(verifyAgentRequest(KEY, h1, 'POST', '/api/v1/agent/get_course_price', '{"a":1}', now + 6 * 60_000)).toMatchObject({ reason: 'SKEW' })
  })
  it('nonce لا يُقبل مرتين', async () => {
    const n = uniq('nonce')
    expect(await consumeNonce(h.db, n)).toBe(true)
    expect(await consumeNonce(h.db, n)).toBe(false)
  })
  it('تقنيع الهاتف', () => {
    expect(maskPhone('+213550808122')).toBe('05•••••122')
    expect(maskPhone(null)).toBeNull()
  })
})
