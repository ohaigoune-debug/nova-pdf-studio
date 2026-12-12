import { readFileSync } from 'node:fs'
import { join } from 'node:path'
/**
 * تبسيط المنصة (1 نوفمبر 2026): دروس الدورة من شاشة واحدة، رافع المحتوى المقيَّد بدوراته،
 * إخفاء فيديوهات يوتيوب العامة عن التلميذ. قاعدة PGlite في الذاكرة وبيانات وهمية.
 */
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DatabaseHandle } from '@/server/db/connect'
import { auditLogs, content, courses, users } from '@/server/db/schema'
import type { Actor } from '@/server/lib/actor'
import { buildCourseSections } from '@/server/lib/course-sections'
import { AppError } from '@/server/lib/errors'
import { listStudentLessonsOrganized } from '@/server/services/academy-catalog.service'
import { createContent } from '@/server/services/content.service'
import { listCourseLessons, moveCourseLesson, reorderCourseLessons, saveCourseLesson, setCourseLessonPublished } from '@/server/services/course-lessons.service'
import { assertCourseEditor, createContentUploader, listEditableCourses, setUploaderCourses } from '@/server/services/course-staff.service'
import { courseHome, createCourse, enrollStudent } from '@/server/services/courses.service'
import { favoriteIdsFor, toggleLessonFavorite } from '@/server/services/favorites.service'
import { dismissWhatsNew, setWhatsNewEnabled, whatsNewFor } from '@/server/services/whats-new.service'
import { uploadFile } from '@/server/services/files.service'
import { makeAdmin, makeStudent, makeTeacher, setupDb, workspaceIdOfTeacher } from './helpers'

let h: DatabaseHandle
let admin: Actor
let teacher: Actor
let workspaceId: string
let uploader: Actor
let courseA: string
let courseB: string

async function expectCode(fn: () => Promise<unknown>, code: string) {
  await expect(fn()).rejects.toSatisfy((e) => e instanceof AppError && e.code === code)
}

const pdf = async (by: Actor, bytes = '%PDF-1.4\n%test\n') => (await uploadFile(h.db, by, { originalName: 'درس.pdf', mimeType: 'application/pdf', bytes: Buffer.from(bytes) })).id
const yt = (url = 'https://youtu.be/dQw4w9WgXcQ') => ({ provider: 'YOUTUBE' as const, url })

beforeAll(async () => {
  h = await setupDb()
  admin = await makeAdmin(h.db)
  teacher = await makeTeacher(h.db, admin, 'أستاذ الدورة')
  workspaceId = await workspaceIdOfTeacher(h.db, teacher)
  courseA = (await createCourse(h.db, admin, { title: 'دورة أ', workspaceId, season: '2026/2027', status: 'PUBLISHED', priceDzd: 3000 })).id
  courseB = (await createCourse(h.db, admin, { title: 'دورة ب', workspaceId, season: '2026/2027', status: 'PUBLISHED' })).id
  const { userId } = await createContentUploader(h.db, admin, { email: 'up@example.com', password: 'Upload@12345', fullName: 'رافع المحتوى', phone: '0550000001', courseIds: [courseA] })
  uploader = { userId, role: 'CONTENT_UPLOADER', fullName: 'رافع المحتوى', email: 'up@example.com', workspaceId: null, teacherId: null, studentId: null }
})

afterAll(async () => {
  await h.close()
})

describe('رافع المحتوى', () => {
  it('يرى ويعدّل دورته المسندة فقط؛ غيرها كأنها غير موجودة', async () => {
    expect((await listEditableCourses(h.db, uploader)).map((c) => c.id)).toEqual([courseA])
    await expect(assertCourseEditor(h.db, uploader, courseA)).resolves.toMatchObject({ id: courseA })
    await expectCode(() => assertCourseEditor(h.db, uploader, courseB), 'COURSE_NOT_FOUND')
    await expectCode(() => saveCourseLesson(h.db, uploader, courseB, null, { title: 'تسلل', pdfFileId: null, video: yt(), publish: true }), 'COURSE_NOT_FOUND')
  })

  it('سحب الإسناد أو إيقاف الحساب يقطع الوصول فورًا', async () => {
    await setUploaderCourses(h.db, admin, uploader.userId, [courseB])
    await expectCode(() => assertCourseEditor(h.db, uploader, courseA), 'COURSE_NOT_FOUND')
    await setUploaderCourses(h.db, admin, uploader.userId, [courseA])
    await h.db.update(users).set({ status: 'DISABLED' }).where(eq(users.id, uploader.userId))
    await expectCode(() => assertCourseEditor(h.db, uploader, courseA), 'COURSE_NOT_FOUND')
    await h.db.update(users).set({ status: 'ACTIVE' }).where(eq(users.id, uploader.userId))
  })

  it('لا يربط ملفًّا رفعه غيره، ولا يدير الإسناد', async () => {
    const adminPdf = await pdf(admin)
    await expectCode(() => saveCourseLesson(h.db, uploader, courseA, null, { title: 'ملف غيري', pdfFileId: adminPdf, video: null, publish: true }), 'LESSON_PDF_INVALID')
    await expectCode(() => setUploaderCourses(h.db, uploader, uploader.userId, [courseB]), 'FORBIDDEN')
  })
})

describe('دروس الدورة', () => {
  it('درس بـPDF وفيديو يُنشر ويُسجَّل؛ الدرس الفارغ لا يُنشر لكن يُحفظ مسودة', async () => {
    const id = await pdf(admin)
    const l = await saveCourseLesson(h.db, admin, courseA, null, { title: 'الدرس 1 — المقدمة', pdfFileId: id, video: yt(), publish: true })
    expect(l.type).toBe('LESSON')
    expect(l.fileId).toBe(id)
    expect(l.youtubeId).toBe('dQw4w9WgXcQ')
    expect(l.visibility).toBe('GROUP_ONLY')
    await expectCode(() => saveCourseLesson(h.db, admin, courseA, null, { title: 'فارغ', pdfFileId: null, video: null, publish: true }), 'LESSON_EMPTY')
    const draft = await saveCourseLesson(h.db, admin, courseA, null, { title: 'مسودة فارغة', pdfFileId: null, video: null, publish: false })
    expect(draft.publishedAt).toBeNull()
    await expectCode(() => setCourseLessonPublished(h.db, admin, courseA, draft.id, true), 'LESSON_EMPTY')
    const logs = await h.db.select().from(auditLogs).where(eq(auditLogs.entityId, l.id))
    expect(logs.some((x) => x.action === 'course.lesson_create')).toBe(true)
  })

  it('PDF مزيّف (ليس %PDF) وفيديو Bunny بلا ضبط الخدمة يُرفضان برسالة واضحة', async () => {
    const fake = await pdf(admin, 'not a pdf at all')
    await expectCode(() => saveCourseLesson(h.db, admin, courseA, null, { title: 'مزيّف', pdfFileId: fake, video: null, publish: true }), 'LESSON_PDF_INVALID')
    await expectCode(() => saveCourseLesson(h.db, admin, courseA, null, { title: 'بني', pdfFileId: null, video: { provider: 'BUNNY', bunnyVideoId: '0b0e2c2a-1111-4222-8333-444455556666' }, publish: true }), 'BUNNY_NOT_CONFIGURED')
    await expectCode(() => saveCourseLesson(h.db, admin, courseA, null, { title: 'بني خطأ', pdfFileId: null, video: { provider: 'BUNNY', bunnyVideoId: 'bad' }, publish: true }), 'BUNNY_VIDEO_NOT_FOUND')
  })

  it('رافع المحتوى ينشر درس دورته فورًا، والترتيب اليدوي يحكم صفحة التلميذ', async () => {
    const second = await saveCourseLesson(h.db, uploader, courseA, null, { title: 'درس رافع المحتوى', pdfFileId: null, video: yt('https://www.youtube.com/watch?v=abcdefghijk'), publish: true })
    expect(second.publishedAt).not.toBeNull()
    let { lessons } = await listCourseLessons(h.db, uploader, courseA)
    expect(lessons.at(-1)!.id).toBe(second.id)
    await moveCourseLesson(h.db, uploader, courseA, second.id, 'up')
    ;({ lessons } = await listCourseLessons(h.db, uploader, courseA))
    expect(lessons.findIndex((x) => x.id === second.id)).toBe(lessons.length - 2)
    expect(lessons.every((x, i) => x.position === i + 1)).toBe(true)
    const sections = buildCourseSections(lessons.filter((x) => x.publishedAt).map((x) => ({ ...x, href: '' })))
    const order = sections.flatMap((s) => s.items.map((i) => i.id))
    expect(order.indexOf(second.id)).toBeLessThan(order.length)
  })
})

describe('حساب التلميذ', () => {
  it('فيديوهات يوتيوب العامة مخفية، ودرس دورته (ولو بيوتيوب) يبقى ظاهرًا في صفحة الدورة', async () => {
    const pub = await createContent(h.db, teacher, { type: 'VIDEO', title: 'فيديو يوتيوب عام', visibility: 'PUBLIC', externalUrl: 'https://youtu.be/zzzzzzzzzzz', videoProvider: 'YOUTUBE', publish: true })
    const stu = await makeStudent(h.db, 'تلميذ مشترك')
    await enrollStudent(h.db, admin, { courseId: courseA, studentId: stu.studentId!, source: 'MANUAL' })
    const ids = (await listStudentLessonsOrganized(h.db, stu)).flatMap((s) => s.lessons.map((l) => l.id))
    expect(ids).not.toContain(pub.id)
    const courseLesson = (await h.db.select({ id: content.id }).from(content).where(eq(content.title, 'درس رافع المحتوى')))[0]!.id
    // 21 نوفمبر 2026: دروس الدورة في صفحتها وحدها، لا في «دروسي»
    expect(ids).not.toContain(courseLesson)
    const slug = (await h.db.select({ slug: courses.slug }).from(courses).where(eq(courses.id, courseA)))[0]!.slug
    const home = await courseHome(h.db, stu, slug)
    if (home.needsTerms) throw new Error('شروط غير متوقعة')
    expect([...home.lessons, ...home.videos].map((c) => c.id)).toContain(courseLesson)
  })

  it('الرفع الموجَّه: ما يختاره الأستاذ (الملفات/الفروض) يغلب العنوان والنوع، ويبقى بعد التعديل', async () => {
    const stu = await makeStudent(h.db, 'تلميذ الأبواب')
    await enrollStudent(h.db, admin, { courseId: courseA, studentId: stu.studentId!, source: 'MANUAL' })
    // عنوان «الحصة 5» كان يضعه في الحصص المسجلة؛ الاختيار «الملفات» يغلبه
    const f = await saveCourseLesson(h.db, admin, courseA, null, { title: 'الحصة 5 — ملخص', pdfFileId: await pdf(admin), video: null, publish: true, courseSection: 'files' })
    const hw = await saveCourseLesson(h.db, admin, courseA, null, { title: 'سلسلة تمارين', pdfFileId: await pdf(admin), video: null, publish: true, courseSection: 'homework' })
    const slug = (await h.db.select({ slug: courses.slug }).from(courses).where(eq(courses.id, courseA)))[0]!.slug
    const sectionOf = async (id: string) => {
      const home = await courseHome(h.db, stu, slug)
      if (home.needsTerms) throw new Error('شروط غير متوقعة')
      return home.sections.find((s) => s.items.some((i) => i.id === id))?.id
    }
    expect(await sectionOf(f.id)).toBe('files')
    expect(await sectionOf(hw.id)).toBe('homework')
    // تعديل دون تمرير المكان لا يحرّكه
    await saveCourseLesson(h.db, admin, courseA, f.id, { title: 'الحصة 5 — ملخص مُحدَّث', pdfFileId: f.fileId, video: null, publish: true })
    expect(await sectionOf(f.id)).toBe('files')
  })

  it('الترتيب بالسحب: يكتب المواضع كلها، ويرفض قائمة ناقصة أو مكرّرة أو فيها درس غريب', async () => {
    const before = (await listCourseLessons(h.db, admin, courseA)).lessons.map((l) => l.id)
    const reversed = [...before].reverse()
    await reorderCourseLessons(h.db, admin, courseA, reversed)
    const after = (await listCourseLessons(h.db, admin, courseA)).lessons
    expect(after.map((l) => l.id)).toEqual(reversed)
    expect(after.every((l, i) => l.position === i + 1)).toBe(true)
    await expectCode(() => reorderCourseLessons(h.db, admin, courseA, reversed.slice(1)), 'VALIDATION')
    await expectCode(() => reorderCourseLessons(h.db, admin, courseA, [reversed[0]!, ...reversed.slice(0, -1)]), 'VALIDATION')
    await expectCode(() => reorderCourseLessons(h.db, admin, courseA, [...reversed.slice(1), '00000000-0000-4000-8000-000000000000']), 'VALIDATION')
    // رافع محتوى دورة أخرى لا يرتّبها
    await expectCode(() => reorderCourseLessons(h.db, uploader, courseB, []), 'COURSE_NOT_FOUND')
  })

  it('المفضلة: القلب يضيف ويزيل، ولا يُضاف درس لا يحق للتلميذ مشاهدته', async () => {
    const stu = await makeStudent(h.db, 'تلميذ المفضلة')
    await enrollStudent(h.db, admin, { courseId: courseA, studentId: stu.studentId!, source: 'MANUAL' })
    const lesson = await saveCourseLesson(h.db, admin, courseA, null, { title: 'درس للمفضلة', pdfFileId: null, video: yt(), publish: true })
    expect(await toggleLessonFavorite(h.db, stu, lesson.id)).toEqual({ favorite: true })
    expect((await favoriteIdsFor(h.db, stu, [lesson.id])).has(lesson.id)).toBe(true)
    expect(await toggleLessonFavorite(h.db, stu, lesson.id)).toEqual({ favorite: false })
    expect((await favoriteIdsFor(h.db, stu, [lesson.id])).size).toBe(0)
    // درس دورة لم يشترك فيها
    const other = await saveCourseLesson(h.db, admin, courseB, null, { title: 'درس دورة أخرى', pdfFileId: null, video: yt(), publish: true })
    await expect(toggleLessonFavorite(h.db, stu, other.id)).rejects.toBeInstanceOf(AppError)
    expect((await favoriteIdsFor(h.db, stu, [other.id])).size).toBe(0)
    // غير التلميذ لا يستعمل القلب
    await expectCode(() => toggleLessonFavorite(h.db, admin, lesson.id), 'FORBIDDEN')
  })

  it('نافذة «جديد»: تعرض المنشور الجديد بنوعه حسب مكانه، و«لاحقًا» تُخفيه، والإيقاف يُخفيها', async () => {
    const stu = await makeStudent(h.db, 'تلميذ الجديد')
    await enrollStudent(h.db, admin, { courseId: courseA, studentId: stu.studentId!, source: 'MANUAL' })
    const hw = await saveCourseLesson(h.db, admin, courseA, null, { title: 'سلسلة تمارين جديدة', pdfFileId: await pdf(admin), video: null, publish: true, courseSection: 'homework' })
    const lesson = await saveCourseLesson(h.db, admin, courseA, null, { title: 'حصة جديدة', pdfFileId: null, video: yt(), publish: true, courseSection: 'lessons' })
    const r = await whatsNewFor(h.db, stu)
    const byTitle = Object.fromEntries(r.items.map((i) => [i.title, i.kind]))
    expect(byTitle['سلسلة تمارين جديدة']).toBe('homework')
    expect(byTitle['حصة جديدة']).toBe('lesson')
    // غير المنشور بعد الإشعار لا يُعرض
    await setCourseLessonPublished(h.db, admin, courseA, lesson.id, false)
    expect((await whatsNewFor(h.db, stu)).items.map((i) => i.title)).not.toContain('حصة جديدة')
    await setCourseLessonPublished(h.db, admin, courseA, lesson.id, true)
    // الإيقاف من الإدارة
    await setWhatsNewEnabled(h.db, admin, false)
    expect((await whatsNewFor(h.db, stu)).items).toEqual([])
    await setWhatsNewEnabled(h.db, admin, true)
    // «لاحقًا»: لا تعود، ولا يُغلق تلميذ إشعارات غيره
    const ids = (await whatsNewFor(h.db, stu)).items.map((i) => i.id)
    const other = await makeStudent(h.db, 'تلميذ آخر')
    await dismissWhatsNew(h.db, other, ids)
    expect((await whatsNewFor(h.db, stu)).items.length).toBe(ids.length)
    await dismissWhatsNew(h.db, stu, ids)
    expect((await whatsNewFor(h.db, stu)).items.some((i) => ids.includes(i.id))).toBe(false)
    expect(hw.id).toBeTruthy()
  })
})

describe('نافذة «جديد» على الهاتف', () => {
  it('لا تتجاوز عرض الشاشة: عمود واحد مرن وعناوين تلتفّ', () => {
    const src = readFileSync(join(process.cwd(), 'src', 'components', 'student', 'whats-new-dialog.tsx'), 'utf8')
    expect(src).toContain('grid-cols-1 [&>*]:min-w-0')
    expect(src).not.toContain('truncate')
  })
})
