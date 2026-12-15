/* eslint-disable @typescript-eslint/no-explicit-any -- نتائج البوابة JSON حرّة في الاختبار */
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DatabaseHandle } from '@/server/db/connect'
import { lessonComments, notifications } from '@/server/db/schema'
import type { Actor } from '@/server/lib/actor'
import { verifyAgentRequest } from '@/server/lib/agent-hmac'
import { AppError } from '@/server/lib/errors'
import { createContent } from '@/server/services/content.service'
import { createCourse, enrollStudent } from '@/server/services/courses.service'
import { addLessonComment, listLessonComments, listPendingComments, moderateLessonComment } from '@/server/services/lesson-extras.service'
import { runTeacherTool, studentRefOf } from '@/server/services/teacher-gateway.service'
import { makeAdmin, makeStudent, makeTeacher, setupDb, workspaceIdOfTeacher } from './helpers'

const KEY = 'k'.repeat(64)
let h: DatabaseHandle
let admin: Actor
let teacher: Actor
let amine: Actor
let other: Actor
let lesson: Awaited<ReturnType<typeof createContent>>
const run = (tool: string, input: Record<string, unknown> = {}) => runTeacherTool(h.db, KEY, tool, input) as Promise<any>
async function expectCode(fn: () => Promise<unknown>, code: string) {
  await expect(fn()).rejects.toSatisfy((e) => e instanceof AppError && e.code === code)
}

beforeAll(async () => {
  h = await setupDb()
  admin = await makeAdmin(h.db)
  teacher = await makeTeacher(h.db, admin, 'أستاذ العربية')
  amine = await makeStudent(h.db, 'أمين بن علي')
  other = await makeStudent(h.db, 'تلميذ ثانٍ')
  const workspaceId = await workspaceIdOfTeacher(h.db, teacher)
  const course = await createCourse(h.db, admin, { title: 'دورة الأدب العربي', workspaceId, season: '2026/2027', status: 'PUBLISHED' })
  for (const s of [amine, other]) await enrollStudent(h.db, admin, { courseId: course.id, studentId: s.studentId!, source: 'MANUAL' })
  lesson = await createContent(h.db, teacher, { type: 'LESSON', title: 'الحصة 3 — الصورة البيانية', visibility: 'GROUP_ONLY', groupIds: [course.groupId], body: '<p>التشبيه البليغ: حذف الأداة ووجه الشبه.</p>', publish: true })
})
afterAll(async () => {
  await h.close()
})

describe('بوابة NOVA Teacher', () => {
  it('التوقيع: مطابق لطريقة NOVA Teacher (HMAC + nonce)', () => {
    const path = '/api/v1/teacher/ping'
    const body = JSON.stringify({ input: {} })
    const ts = String(Date.now())
    const nonce = randomUUID()
    const sig = createHmac('sha256', KEY).update(`${ts}\n${nonce}\nPOST\n${path}\n${createHash('sha256').update(body).digest('hex')}`).digest('hex')
    const headers = new Headers({ 'x-nova-ts': ts, 'x-nova-nonce': nonce, 'x-nova-signature': sig })
    expect(verifyAgentRequest(KEY, headers, 'POST', path, body).ok).toBe(true)
    expect(verifyAgentRequest('x'.repeat(64), headers, 'POST', path, body).ok).toBe(false)
  })

  it('جلب التعليقات الجديدة بالمؤشر، بسياق الحصة، بلا اسم ولا معرّف', async () => {
    await addLessonComment(h.db, amine, lesson.slug, 'ما الفرق بين التشبيه البليغ والاستعارة؟')
    await addLessonComment(h.db, other, lesson.slug, 'شكرا أستاذ')
    const r = await run('list_new_comments', { limit: 10 })
    expect(r.comments).toHaveLength(2)
    const c = r.comments[0]
    expect(c.body).toContain('التشبيه البليغ')
    expect(c.lesson.title).toBe('الحصة 3 — الصورة البيانية')
    expect(c.lesson.course.title).toBe('دورة الأدب العربي')
    expect(c.studentRef).toBe(studentRefOf(KEY, amine.userId))
    expect(JSON.stringify(r)).not.toContain(amine.userId)
    expect(JSON.stringify(r)).not.toContain('أمين')
    const again = await run('list_new_comments', { after: r.next })
    expect(again.comments).toHaveLength(0)
  })

  it('سياق الحصة والتلميذ: معلومات دراسية دنيا', async () => {
    const ctx = await run('lesson_context', { contentId: lesson.id })
    expect(ctx.bodyExcerpt).toContain('التشبيه البليغ')
    expect(ctx.bodyExcerpt).not.toContain('<p>')
    const [first] = (await run('list_new_comments')).comments
    const st = await run('student_context', { commentId: first.commentId })
    expect(Object.keys(st).sort()).toEqual(['level', 'questionsInThisLesson', 'stream', 'studentRef'])
    expect(st.questionsInThisLesson).toBe(1)
  })

  it('النشر باسم الأستاذ الذكي: يراه صاحب التعليق مميَّزًا، ويُخطر مرة واحدة، والتعديل لا يكرر الإشعار', async () => {
    const [first] = (await run('list_new_comments')).comments
    const p = await run('publish_reply', { commentId: first.commentId, reply: 'التشبيه البليغ يُذكر فيه الطرفان، والاستعارة يُحذف فيها أحدهما.' })
    expect(p).toMatchObject({ replyAuthor: 'NOVA_TEACHER', status: 'PENDING', notified: true })
    const mine = await listLessonComments(h.db, amine, lesson.id)
    expect(mine[0]).toMatchObject({ replyAuthor: 'NOVA_TEACHER', status: 'PENDING' })
    expect(await listLessonComments(h.db, other, lesson.id).then((x) => x.some((c) => c.reply))).toBe(false)
    const edit = await run('publish_reply', { commentId: first.commentId, reply: 'نص معدَّل للإجابة نفسها.' })
    expect(edit).toMatchObject({ edited: true, notified: false })
    const notes = await h.db.select().from(notifications).where(eq(notifications.userId, amine.userId))
    expect(notes.filter((n) => n.title.includes('الأستاذ الذكي'))).toHaveLength(1)
  })

  it('موافقة الأستاذ دون كتابة ردّ تُبقي ردّ الأستاذ الذكي؛ وردّه المكتوب يحلّ محلّه ولا يُكتب فوقه بعدها', async () => {
    const pending = await listPendingComments(h.db, teacher)
    const target = pending.find((p) => p.replyAuthor === 'NOVA_TEACHER')!
    expect(target.reply).toBe('نص معدَّل للإجابة نفسها.')
    await moderateLessonComment(h.db, teacher, target.id, 'APPROVED', null)
    const seen = await listLessonComments(h.db, other, lesson.id)
    expect(seen.find((c) => c.id === target.id)).toMatchObject({ reply: 'نص معدَّل للإجابة نفسها.', replyAuthor: 'NOVA_TEACHER' })
    await moderateLessonComment(h.db, teacher, target.id, 'APPROVED', 'ردّي أنا')
    expect((await run('comment_states', { commentIds: [target.id] })).states[0]).toMatchObject({ replyAuthor: 'TEACHER', reply: 'ردّي أنا' })
    await expectCode(() => run('publish_reply', { commentId: target.id, reply: 'محاولة كتابة فوق ردّ الأستاذ' }), 'COMMENT_HUMAN_REPLIED')
    expect((await run('retract_reply', { commentId: target.id })).retracted).toBe(false)
  })

  it('approve=true ينشر التعليق للجميع مع الرد؛ السحب يزيل ردّ الأستاذ الذكي وحده؛ المرفوض لا يُجاب', async () => {
    const c = await addLessonComment(h.db, amine, lesson.slug, 'كيف أعرب «كأنّ» في البيت؟')
    await run('publish_reply', { commentId: c.id, reply: 'كأنّ حرف تشبيه ونصب.', approve: true })
    expect((await listLessonComments(h.db, other, lesson.id)).some((x) => x.id === c.id)).toBe(true)
    expect((await run('retract_reply', { commentId: c.id })).retracted).toBe(true)
    const [row] = await h.db.select().from(lessonComments).where(eq(lessonComments.id, c.id))
    expect(row!.reply).toBeNull()
    const bad = await addLessonComment(h.db, other, lesson.slug, 'تعليق مرفوض')
    await moderateLessonComment(h.db, teacher, bad.id, 'REJECTED')
    await expectCode(() => run('publish_reply', { commentId: bad.id, reply: 'رد' }), 'VALIDATION')
    expect((await run('list_new_comments', { limit: 100 })).comments.some((x: any) => x.commentId === bad.id)).toBe(false)
  })

  it('صورة مرفقة بالتعليق: تُحفظ خاصة، تُعرض برابط موقّع، تصل NOVA Teacher، وتُرفض غير الصور', async () => {
    // أصغر JPEG صالح (توقيع FFD8FF) — يكفي لفحص النوع الحقيقي
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1), Buffer.from([0xff, 0xd9])])
    const c = await addLessonComment(h.db, amine, lesson.slug, '', { name: 'x.jpg', mimeType: 'image/jpeg', bytes: jpeg })
    const mine = (await listLessonComments(h.db, amine, lesson.id)).find((x) => x.id === c.id)!
    expect(mine.body).toBe('صورة مرفقة')
    expect(mine.imageUrl).toMatch(/^\/api\/v1\/files\/[0-9a-f-]{36}\?exp=\d+&sig=/)
    expect((await listPendingComments(h.db, teacher)).find((x) => x.id === c.id)?.imageUrl).toBeTruthy()
    const listed = (await run('list_new_comments', { limit: 100 })).comments.find((x: any) => x.commentId === c.id)
    expect(listed.hasImage).toBe(true)
    const img = await run('comment_image', { commentId: c.id })
    expect(img.mimeType).toBe('image/jpeg')
    expect(Buffer.from(img.base64, 'base64').equals(jpeg)).toBe(true)
    await expectCode(() => addLessonComment(h.db, amine, lesson.slug, 'ملف مزوّر', { name: 'x.jpg', mimeType: 'image/jpeg', bytes: Buffer.from('<?php echo 1; ?>') }), 'FILE_TYPE_NOT_ALLOWED')
    await expectCode(() => addLessonComment(h.db, amine, lesson.slug, ''), 'VALIDATION')
    const noImg = (await listLessonComments(h.db, amine, lesson.id)).find((x) => x.body.includes('التشبيه'))!
    await expectCode(() => run('comment_image', { commentId: noImg.id }), 'NOT_FOUND')
  })

  it('مدخلات غير صالحة تُرفض، وقائمة النطاقات تعيد الدورات', async () => {
    await expectCode(() => run('lesson_context', { contentId: 'x' }), 'VALIDATION')
    await expectCode(() => run('publish_reply', { commentId: randomUUID(), reply: 'رد' }), 'NOT_FOUND')
    const s = await run('list_scopes')
    expect(s.courses.some((c: any) => c.title === 'دورة الأدب العربي')).toBe(true)
  })
})
