import { describe, expect, it, vi } from 'vitest'
import { netbeopenSender } from '@/server/lib/sms'
import { normalizeDzMobile, smsSegments } from '@/server/services/promo-sms.service'

describe('promo sms helpers', () => {
  it('normalizes algerian mobiles and rejects others', () => {
    expect(normalizeDzMobile('+213 661 23 45 67')).toBe('0661234567')
    expect(normalizeDzMobile('00213550808122')).toBe('0550808122')
    expect(normalizeDzMobile('0560097169')).toBe('0560097169')
    expect(normalizeDzMobile('0212345678')).toBeNull()
    expect(normalizeDzMobile(null)).toBeNull()
  })
  it('counts segments (UCS-2 70/67, GSM 160/153)', () => {
    expect(smsSegments('a'.repeat(160)).segments).toBe(1)
    expect(smsSegments('a'.repeat(161)).segments).toBe(2)
    expect(smsSegments('ا'.repeat(70)).segments).toBe(1)
    expect(smsSegments('ا'.repeat(71)).segments).toBe(2)
    expect(smsSegments('ا'.repeat(135)).segments).toBe(3)
    expect(smsSegments('').segments).toBe(0)
  })
})

describe('netbeopen batch', () => {
  it('dedupes, chunks by 1000 and posts to /messages/batch', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    const s = netbeopenSender('tok', { baseUrl: 'https://x.test', fetchImpl: fetchImpl as unknown as typeof fetch })
    const phones = Array.from({ length: 2300 }, (_, i) => `05${String(10000000 + i)}`)
    const r = await s.sendBatch([...phones, phones[0] as string], 'نص')
    expect(r).toEqual({ chunks: 3, recipients: 2300 })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://x.test/api/v1/messages/batch')
    expect(JSON.parse(init.body as string).to).toHaveLength(1000)
  })
})

describe('netbeopen balance', () => {
  it('finds a balance-like number at any depth (number or numeric string)', async () => {
    const { pickBalance } = await import('@/server/lib/sms')
    expect(pickBalance({ balance: 1234 })).toBe(1234)
    expect(pickBalance({ data: { account: { sms_credits: '870' } } })).toBe(870)
    expect(pickBalance({ solde: 12.5 })).toBe(12.5)
    expect(pickBalance({ name: 'x', id: 5 })).toBeNull()
    expect(pickBalance(null)).toBeNull()
  })
  it('probes the usual paths until one returns a balance, and stops on 401', async () => {
    const { netbeopenBalance } = await import('@/server/lib/sms')
    const calls: string[] = []
    const fetchImpl = vi.fn(async (url: string) => {
      calls.push(url)
      return url.endsWith('/api/v1/account') ? new Response(JSON.stringify({ data: { balance: 4200 } }), { status: 200 }) : new Response('nope', { status: 404 })
    })
    const r = await netbeopenBalance('tok', { baseUrl: 'https://x.test', fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(r).toEqual({ ok: true, value: 4200, path: '/api/v1/account' })
    expect(calls).toEqual(['https://x.test/api/v1/balance', 'https://x.test/api/v1/account/balance', 'https://x.test/api/v1/account'])
    const denied = await netbeopenBalance('tok', { baseUrl: 'https://x.test', fetchImpl: (async () => new Response('', { status: 401 })) as unknown as typeof fetch })
    expect(denied.ok).toBe(false)
  })
})

describe('promo audience: individual numbers', () => {
  it('cleans, dedupes and applies opt-out to typed numbers', async () => {
    const { setupDb } = await import('./helpers')
    const { addOptOut, resolveAudience } = await import('@/server/services/promo-sms.service')
    const h = await setupDb()
    try {
      await addOptOut(h.db, '0770000000')
      const r = await resolveAudience(h.db, { kind: 'PHONES', phones: ['0550000000', '+213550000000', '123', '0770000000'] })
      expect(r).toEqual({ phones: ['0550000000'], skippedInvalid: 1, skippedOptOut: 1 })
    } finally {
      await h.close()
    }
  })
})

describe('promo course list', () => {
  it('hides deleted courses and counts active subscribers', async () => {
    const { setupDb, makeAdmin, makeTeacher, makeStudent, workspaceIdOfTeacher } = await import('./helpers')
    const { createCourse, enrollStudent } = await import('@/server/services/courses.service')
    const { listPromoCourses } = await import('@/server/services/promo-sms.service')
    const { courses } = await import('@/server/db/schema')
    const { eq } = await import('drizzle-orm')
    const h = await setupDb()
    try {
      const admin = await makeAdmin(h.db)
      const teacher = await makeTeacher(h.db, admin, 'أستاذ')
      const workspaceId = await workspaceIdOfTeacher(h.db, teacher)
      const kept = await createCourse(h.db, admin, { title: 'دورة باقية', workspaceId, season: '2026/2027', status: 'PUBLISHED' })
      const gone = await createCourse(h.db, admin, { title: 'دورة محذوفة', workspaceId, season: '2026/2027', status: 'PUBLISHED' })
      const stu = await makeStudent(h.db, 'تلميذ')
      await enrollStudent(h.db, admin, { courseId: kept.id, studentId: stu.studentId!, source: 'MANUAL' })
      await h.db.update(courses).set({ deletedAt: new Date() }).where(eq(courses.id, gone.id))
      const list = await listPromoCourses(h.db)
      expect(list.map((c) => c.title)).toEqual(['دورة باقية'])
      expect(list[0]!.active).toBe(1)
    } finally {
      await h.close()
    }
  })
})

describe('promo audience: wilaya', () => {
  it('targets active students of one wilaya, optionally only a course’s subscribers', async () => {
    const { setupDb, makeAdmin, makeTeacher, makeStudent, workspaceIdOfTeacher } = await import('./helpers')
    const { createCourse, enrollStudent } = await import('@/server/services/courses.service')
    const { listPromoWilayas, resolveAudience } = await import('@/server/services/promo-sms.service')
    const { profiles, students, wilayas } = await import('@/server/db/schema')
    const { eq } = await import('drizzle-orm')
    const h = await setupDb()
    try {
      const admin = await makeAdmin(h.db)
      const teacher = await makeTeacher(h.db, admin, 'أستاذ')
      const course = await createCourse(h.db, admin, { title: 'مراجعة فصلية', workspaceId: await workspaceIdOfTeacher(h.db, teacher), season: '2026/2027', status: 'PUBLISHED' })
      const [w1, w2] = await h.db.select({ id: wilayas.id }).from(wilayas).limit(2)
      const mk = async (name: string, phone: string, wilayaId: string) => {
        const s = await makeStudent(h.db, name)
        await h.db.update(students).set({ wilayaId }).where(eq(students.id, s.studentId!))
        await h.db.update(profiles).set({ phone, phoneVerifiedAt: new Date() }).where(eq(profiles.userId, s.userId))
        return s
      }
      const a = await mk('أ', '0550000001', w1!.id)
      await mk('ب', '0550000002', w1!.id)
      await mk('ج', '0550000003', w2!.id)
      await enrollStudent(h.db, admin, { courseId: course.id, studentId: a.studentId!, source: 'MANUAL' })
      expect((await resolveAudience(h.db, { kind: 'WILAYA', wilayaId: w1!.id })).phones.sort()).toEqual(['0550000001', '0550000002'])
      expect((await resolveAudience(h.db, { kind: 'WILAYA', wilayaId: w1!.id, courseId: course.id })).phones).toEqual(['0550000001'])
      const list = await listPromoWilayas(h.db)
      expect(list.find((w) => w.id === w1!.id)?.students).toBe(2)
    } finally {
      await h.close()
    }
  })
})
