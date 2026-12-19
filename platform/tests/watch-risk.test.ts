/**
 * نشاط مشبوه — «المشاهدة السريعة» (19 ديسمبر 2026): من يفتح دروس فيديو كثيرة لأول مرة في مدة قصيرة.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DatabaseHandle } from '@/server/db/connect'
import { mediaViews } from '@/server/db/schema'
import type { Actor } from '@/server/lib/actor'
import { AppError } from '@/server/lib/errors'
import { createContent } from '@/server/services/content.service'
import { listWatchRisk, normalizeWatchRiskOptions, scoreWatchRisk, watchRiskCounts, type WatchRiskMetrics } from '@/server/services/watch-risk.service'
import { makeAdmin, makeStudent, makeTeacher, setupDb } from './helpers'

let h: DatabaseHandle
let admin: Actor
let teacher: Actor
let rusher: Actor
let normal: Actor
let rewatcher: Actor
let skimmer: Actor
let videos: string[]
let pdfLike: string
const now = new Date()
const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000)

async function view(user: Actor, contentId: string, startedHoursAgo: number, seconds: number, extra: { ip?: string; viewerKey?: string } = {}) {
  const startedAt = ago(startedHoursAgo)
  await h.db.insert(mediaViews).values({
    contentId,
    userId: user.userId,
    studentId: user.studentId ?? null,
    viewerKey: extra.viewerKey ?? `web-${user.userId.slice(0, 8)}`,
    ip: extra.ip ?? '41.105.1.2',
    startedAt,
    lastSeenAt: new Date(startedAt.getTime() + seconds * 1000),
    secondsWatched: seconds
  })
}

beforeAll(async () => {
  h = await setupDb()
  admin = await makeAdmin(h.db)
  teacher = await makeTeacher(h.db, admin)
  rusher = await makeStudent(h.db, 'تلميذ مستعجل')
  normal = await makeStudent(h.db, 'تلميذ عادي')
  rewatcher = await makeStudent(h.db, 'تلميذ يراجع')
  skimmer = await makeStudent(h.db, 'تلميذ يفتح ويغلق')
  videos = []
  for (let i = 1; i <= 8; i++) {
    const c = await createContent(h.db, teacher, { type: 'VIDEO', title: `الحصة ${i}`, visibility: 'PUBLIC', videoProvider: 'YOUTUBE', externalUrl: 'https://youtu.be/dQw4w9WgXcQ', publish: true })
    videos.push(c.id)
  }
  pdfLike = (await createContent(h.db, teacher, { type: 'LESSON', title: 'ملخص مكتوب', body: 'نص', visibility: 'PUBLIC', publish: true })).id

  // المستعجل: 8 دروس جديدة في آخر ساعتين ونصف، ربع ساعة لكل درس
  for (let i = 0; i < 8; i++) await view(rusher, videos[i]!, 2.5 - i * 0.3, 900)
  // العادي: درسان فقط
  await view(normal, videos[0]!, 5, 1800)
  await view(normal, videos[1]!, 3, 1800)
  // المراجِع: 8 دروس في المدة، لكنه شاهدها كلها قبل عشرة أيام
  for (let i = 0; i < 8; i++) {
    await view(rewatcher, videos[i]!, 240 + i, 1800, { viewerKey: 'web-old' })
    await view(rewatcher, videos[i]!, 4 - i * 0.2, 600)
  }
  // من يفتح ويغلق: 5 دروس، عشر ثوانٍ لكل درس
  for (let i = 0; i < 5; i++) await view(skimmer, videos[i]!, 1 - i * 0.1, 10)
  // محتوى غير فيديو ومشاهدات الأستاذ لا تُحسب
  for (let i = 0; i < 8; i++) await view(normal, pdfLike, 2, 0, { viewerKey: `pdf-${i}` })
  for (let i = 0; i < 8; i++) await view(teacher, videos[i]!, 1, 600)
})
afterAll(async () => h.close())

const base: WatchRiskMetrics = { newLessons: 0, seconds: 0, skimmed: 0, spanHours: 20, distinctIps: 1, devices: 1, accountAgeHours: 24 * 60 }

describe('درجة الخطر', () => {
  it('بلوغ الحدّ وحده متوسط، وضعفه عالٍ، ودونه لا شيء', () => {
    expect(scoreWatchRisk({ ...base, newLessons: 5 }, 24, 6).level).toBeNull()
    expect(scoreWatchRisk({ ...base, newLessons: 6 }, 24, 6)).toMatchObject({ score: 50, level: 'MEDIUM' })
    expect(scoreWatchRisk({ ...base, newLessons: 12 }, 24, 6)).toMatchObject({ score: 70, level: 'HIGH' })
  })

  it('القرائن المساندة ترفع الدرجة وتُذكر أسبابها', () => {
    const r = scoreWatchRisk({ ...base, newLessons: 6, spanHours: 2, accountAgeHours: 10, skimmed: 4 }, 24, 6)
    expect(r.level).toBe('HIGH')
    expect(r.score).toBe(100)
    expect(r.reasons.join(' | ')).toContain('فُتحت أقل من دقيقة')
    expect(r.reasons.join(' | ')).toContain('حساب جديد')
  })

  it('ساعات المشاهدة تُقاس بطول المدة', () => {
    expect(scoreWatchRisk({ ...base, seconds: 7 * 3600 }, 24, 6).score).toBe(20)
    expect(scoreWatchRisk({ ...base, seconds: 11 * 3600 }, 24, 6).score).toBe(35)
    expect(scoreWatchRisk({ ...base, seconds: 11 * 3600 }, 168, 6).score).toBe(0)
  })

  it('اختيار غير مسموح يعود إلى الافتراضي', () => {
    expect(normalizeWatchRiskOptions({ windowHours: 5, lessonLimit: 999 })).toEqual({ windowHours: 24, lessonLimit: 6 })
    expect(normalizeWatchRiskOptions({ windowHours: Number('abc'), lessonLimit: Number(undefined) })).toEqual({ windowHours: 24, lessonLimit: 6 })
    expect(normalizeWatchRiskOptions({ windowHours: 168, lessonLimit: 10 })).toEqual({ windowHours: 168, lessonLimit: 10 })
  })
})

describe('القائمة', () => {
  it('تكشف المستعجل وحده بالإعداد الافتراضي', async () => {
    const r = await listWatchRisk(h.db, admin, { now })
    expect(r.rows.map((x) => x.fullName)).toEqual(['تلميذ مستعجل'])
    const m = r.rows[0]!
    expect(m.userId).toBe(rusher.userId)
    expect(m.code).toBe(rusher.userId.slice(0, 8))
    expect(m.newLessons).toBe(8)
    expect(m.seconds).toBe(8 * 900)
    expect(m.level).toBe('HIGH')
    expect(m.lessons).toHaveLength(8)
    expect(m.lessons[0]!.title).toBe('الحصة 1')
    expect(r.high).toBe(1)
    expect(r.medium).toBe(0)
    expect(await watchRiskCounts(h.db, admin, now)).toEqual({ high: 1, medium: 0 })
  })

  it('إعادة مشاهدة دروس قديمة ليست نشاطًا مشبوهًا، والمحتوى غير الفيديو والأستاذ لا يُحسبان', async () => {
    const r = await listWatchRisk(h.db, admin, { now, lessonLimit: 4 })
    const names = r.rows.map((x) => x.fullName)
    expect(names).not.toContain('تلميذ يراجع')
    expect(names).not.toContain('تلميذ عادي')
    expect(r.rows.some((x) => x.userId === teacher.userId)).toBe(false)
  })

  it('حدّ أقلّ يكشف من يفتح الدروس ويغلقها', async () => {
    const r = await listWatchRisk(h.db, admin, { now, lessonLimit: 4 })
    const m = r.rows.find((x) => x.userId === skimmer.userId)
    expect(m).toBeDefined()
    expect(m!.skimmed).toBe(5)
    expect(m!.level).toBe('HIGH')
    expect(m!.reasons.join(' | ')).toContain('فُتحت أقل من دقيقة')
  })

  it('لا شيء خارج المدة', async () => {
    const r = await listWatchRisk(h.db, admin, { now: new Date(now.getTime() + 30 * 24 * 3_600_000) })
    expect(r.rows).toEqual([])
  })

  it('للمشرف العام وحده', async () => {
    await expect(listWatchRisk(h.db, teacher, { now })).rejects.toSatisfy((e) => e instanceof AppError && e.code === 'FORBIDDEN')
    await expect(listWatchRisk(h.db, rusher, { now })).rejects.toSatisfy((e) => e instanceof AppError && e.code === 'FORBIDDEN')
  })
})
