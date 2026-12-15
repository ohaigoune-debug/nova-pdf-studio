import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DatabaseHandle } from '@/server/db/connect'
import { profiles } from '@/server/db/schema'
import type { Actor } from '@/server/lib/actor'
import { claimTelegramCode, claimTelegramPhone, createTelegramLink, phoneKey, telegramLinkOf, telegramRecipients, telegramStats, unlinkTelegram } from '@/server/services/telegram-link.service'
import { resolveCodes } from '@/server/services/taxonomy.service'
import { seedCurriculum } from '@/server/db/seed-curriculum'
import { createCourse, enrollStudent } from '@/server/services/courses.service'
import { makeAdmin, makeStudent, makeTeacher, publishLegacyCourse, setupDb, workspaceIdOfTeacher } from './helpers'

let h: DatabaseHandle
let amine: Actor
let sara: Actor
let twinA: Actor
let twinB: Actor
const codeOf = (url: string) => new URL(url).searchParams.get('start')!

beforeAll(async () => {
  process.env.TELEGRAM_BOT_USERNAME = 'madrasadz_bot'
  h = await setupDb()
  await seedCurriculum(h.db)
  const admin = await makeAdmin(h.db)
  amine = await makeStudent(h.db, 'أمين بن علي')
  sara = await makeStudent(h.db, 'سارة')
  twinA = await makeStudent(h.db, 'توأم أ')
  twinB = await makeStudent(h.db, 'توأم ب')
  await h.db.update(profiles).set({ phone: '0661234567' }).where(eq(profiles.userId, amine.userId))
  await h.db.update(profiles).set({ phone: '+213 770 00 00 01' }).where(eq(profiles.userId, sara.userId))
  for (const t of [twinA, twinB]) await h.db.update(profiles).set({ phone: '0555000000' }).where(eq(profiles.userId, t.userId))
  const teacher = await makeTeacher(h.db, admin, 'أستاذ')
  const workspaceId = await workspaceIdOfTeacher(h.db, teacher)
  const ids = await resolveCodes(h.db, { level: '3AS', stream: 'SCI', subject: 'ARABIC' })
  const course = await createCourse(h.db, admin, { title: 'دورة اللغة العربية 2027', description: 'دروس', workspaceId, levelId: ids.levelId, subjectId: ids.subjectId, streamIds: [ids.streamId!], season: '2026/2027', priceDzd: 6900, accessEndsOn: '2027-06-30', termsText: '## شروط', status: 'DRAFT' })
  await publishLegacyCourse(h.db, course.id)
  await enrollStudent(h.db, admin, { courseId: course.id, studentId: amine.studentId!, source: 'MANUAL', expiresAt: new Date('2099-06-30T23:00:00Z') })
})

afterAll(async () => {
  delete process.env.TELEGRAM_BOT_USERNAME
  await h.close()
})

describe('ربط تليغرام بالزر', () => {
  it('رمز لمرة واحدة ⇒ ربط ⇒ الاسم الأول والدورات', async () => {
    const { url } = await createTelegramLink(h.db, amine)
    expect(url).toMatch(/^https:\/\/t\.me\/madrasadz_bot\?start=[\w-]{24}$/)
    const r = await claimTelegramCode(h.db, { code: codeOf(url), tgUserId: '1001', chatId: '1001' })
    expect(r).toEqual({ firstName: 'أمين', courses: ['دورة اللغة العربية 2027'] })
    expect((await telegramLinkOf(h.db, amine.userId)).linked).toBe(true)
    await expect(claimTelegramCode(h.db, { code: codeOf(url), tgUserId: '1002', chatId: '1002' })).rejects.toThrow()
  })
  it('رمز منتهٍ أو مزوَّر ⇒ رفض', async () => {
    const { url } = await createTelegramLink(h.db, sara, new Date(Date.now() - 16 * 60_000))
    await expect(claimTelegramCode(h.db, { code: codeOf(url), tgUserId: '2001', chatId: '2001' })).rejects.toThrow()
    await expect(claimTelegramCode(h.db, { code: 'xxxxxxxxxxxxxxxxxxxxxxxx', tgUserId: '2001', chatId: '2001' })).rejects.toThrow()
  })
  it('غير التلميذ لا ينشئ رمزًا', async () => {
    await expect(createTelegramLink(h.db, { ...amine, role: 'TEACHER' } as Actor)).rejects.toThrow()
  })
})

describe('ربط تليغرام بالهاتف', () => {
  it('يطابق آخر 9 أرقام مهما كانت الصيغة', async () => {
    expect(phoneKey('+213 770 00 00 01')).toBe('770000001')
    const r = await claimTelegramPhone(h.db, { phone: '213770000001', tgUserId: '2001', chatId: '2001' })
    expect(r.firstName).toBe('سارة')
  })
  it('رقم مشترك بين حسابين أو غير موجود ⇒ لا ربط', async () => {
    await expect(claimTelegramPhone(h.db, { phone: '0555000000', tgUserId: '3001', chatId: '3001' })).rejects.toThrow()
    await expect(claimTelegramPhone(h.db, { phone: '0699999999', tgUserId: '3002', chatId: '3002' })).rejects.toThrow()
  })
  it('حساب تليغرام واحد ⇒ حساب منصة واحد (الأحدث يحلّ محل القديم)', async () => {
    await claimTelegramPhone(h.db, { phone: '0661234567', tgUserId: '2001', chatId: '2001' })
    expect((await telegramLinkOf(h.db, sara.userId)).linked).toBe(false)
    expect((await telegramLinkOf(h.db, amine.userId)).linked).toBe(true)
  })
})

describe('المستلمون والإحصاء وفكّ الربط', () => {
  it('الكل / المشتركون المفعّلون فقط', async () => {
    await claimTelegramPhone(h.db, { phone: '0770000001', tgUserId: '4001', chatId: '4001' })
    expect((await telegramRecipients(h.db, 'all')).chatIds.sort()).toEqual(['2001', '4001'])
    expect((await telegramRecipients(h.db, 'active')).chatIds).toEqual(['2001'])
    const s = await telegramStats(h.db)
    expect(s).toMatchObject({ linked: 2, linkedActive: 1, botUsername: 'madrasadz_bot' })
  })
  it('حظر البوت ⇒ فكّ الربط', async () => {
    expect(await unlinkTelegram(h.db, '4001')).toEqual({ unlinked: true })
    expect((await telegramLinkOf(h.db, sara.userId)).linked).toBe(false)
  })
})
