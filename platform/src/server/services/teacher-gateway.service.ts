/**
 * بوابة NOVA Teacher — «الأستاذ الذكي» (15 ديسمبر 2026).
 *
 * يتصل بها تطبيق NOVA Teacher المستقل (teacher.madrasadz.com) بتوقيع HMAC بمفتاح مستقل
 * NOVA_TEACHER_SERVICE_KEY (غير مفتاح Nova Agent: كل تطبيق يملك ما يحتاجه فقط).
 *
 * ما تسمح به:
 *  - قراءة تعليقات الحصص الجديدة مع سياقها الدراسي (الحصة، المادة، المستوى، الشعبة، الدورة).
 *  - معلومات دراسية دنيا عن صاحب التعليق: المستوى والشعبة فقط — لا اسم ولا هاتف ولا بريد ولا معرّف.
 *    التلميذ يظهر بمرجع مستعار ثابت (HMAC) يكفي لمنع التكرار ومعرفة أسئلته السابقة.
 *  - نشر ردّ تحت التعليق باسم «الأستاذ الذكي — NOVA Teacher» (أو ردّ بشري يكتبه المالك من لوحته)،
 *    وسحبه أو تعديله. لا يُكتب أبدًا فوق ردّ بشري. لا تعديل لنص التعليق، ولا حذف، ولا شيء خارج التعليقات.
 */
import { createHmac } from 'node:crypto'
import { and, asc, desc, eq, gt, inArray, ne, or, sql } from 'drizzle-orm'
import type { Db } from '@/server/db/client'
import { content, contentTargets, courses, curriculumNodes, files, lessonComments, levels, streams, students, subjects } from '@/server/db/schema'
import { storage } from '@/server/lib/storage'
import { AppError } from '@/server/lib/errors'
import { notifyMany } from './notifications.service'

export const TEACHER_TOOLS = ['ping', 'list_new_comments', 'comment_states', 'lesson_context', 'student_context', 'comment_image', 'publish_reply', 'retract_reply', 'list_scopes'] as const
export type TeacherTool = (typeof TEACHER_TOOLS)[number]

const REPLY_MAX = 4000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const uuid = (v: unknown, field: string) => {
  if (typeof v !== 'string' || !UUID.test(v)) throw new AppError('VALIDATION', { field })
  return v
}
const clamp = (v: unknown, min: number, max: number, d: number) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : d
}
const strip = (html: string | null | undefined, max: number) =>
  (html ?? '')
    .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)

/** مرجع تلميذ مستعار ثابت: لا يُعاد منه المعرّف الحقيقي دون المفتاح */
export function studentRefOf(key: string, userId: string): string {
  return `st_${createHmac('sha256', key).update(`student:${userId}`).digest('hex').slice(0, 20)}`
}

/** الدورة التي تنتمي إليها الحصة (عبر فوج الدورة) — أول دورة مطابقة */
async function courseOfContent(db: Db, contentId: string) {
  const [c] = await db
    .select({ id: courses.id, slug: courses.slug, title: courses.title, subjectId: courses.subjectId, levelId: courses.levelId })
    .from(contentTargets)
    .innerJoin(courses, eq(courses.groupId, contentTargets.groupId))
    .where(eq(contentTargets.contentId, contentId))
    .limit(1)
  return c ?? null
}

async function names(db: Db) {
  const [subs, lvls, strs] = await Promise.all([db.select({ id: subjects.id, code: subjects.code, nameAr: subjects.nameAr }).from(subjects), db.select({ id: levels.id, code: levels.code, nameAr: levels.nameAr }).from(levels), db.select({ id: streams.id, code: streams.code, nameAr: streams.nameAr }).from(streams)])
  const m = (rows: { id: string; code: string; nameAr: string }[]) => new Map(rows.map((r) => [r.id, r]))
  return { subjects: m(subs), levels: m(lvls), streams: m(strs) }
}

async function studentOf(db: Db, userId: string) {
  const [s] = await db.select({ levelId: students.levelId, streamId: students.streamId }).from(students).where(eq(students.userId, userId)).limit(1)
  return s ?? null
}

interface Cursor {
  at: string
  id: string
}

/** تعليقات جديدة بعد المؤشر (created_at, id) — كل الحالات ما عدا المرفوض، بلا أسماء */
async function listNewComments(db: Db, key: string, input: Record<string, unknown>) {
  const limit = clamp(input.limit, 1, 100, 50)
  const after = input.after as Cursor | undefined
  let cond = ne(lessonComments.status, 'REJECTED')
  if (after && typeof after === 'object') {
    const at = new Date(String(after.at))
    if (Number.isNaN(at.getTime())) throw new AppError('VALIDATION', { field: 'after.at' })
    const id = uuid(after.id, 'after.id')
    cond = and(cond, or(gt(lessonComments.createdAt, at), and(eq(lessonComments.createdAt, at), gt(lessonComments.id, id))))!
  }
  const rows = await db
    .select({ c: lessonComments, title: content.title, slug: content.slug, subjectId: content.subjectId, levelId: content.levelId, streamId: content.streamId, nodeTitle: curriculumNodes.title })
    .from(lessonComments)
    .innerJoin(content, eq(content.id, lessonComments.contentId))
    .leftJoin(curriculumNodes, eq(curriculumNodes.id, content.curriculumNodeId))
    .where(cond)
    .orderBy(asc(lessonComments.createdAt), asc(lessonComments.id))
    .limit(limit)
  const n = await names(db)
  const out = []
  for (const r of rows) {
    const course = await courseOfContent(db, r.c.contentId)
    const st = await studentOf(db, r.c.userId)
    const subjectId = r.subjectId ?? course?.subjectId ?? null
    const levelId = r.levelId ?? course?.levelId ?? null
    out.push({
      commentId: r.c.id,
      body: r.c.body,
      status: r.c.status,
      hasReply: Boolean(r.c.reply),
      hasImage: Boolean(r.c.imageFileId),
      replyAuthor: r.c.reply ? (r.c.replyAuthor ?? 'TEACHER') : null,
      createdAt: r.c.createdAt.toISOString(),
      studentRef: studentRefOf(key, r.c.userId),
      studentLevel: st?.levelId ? (n.levels.get(st.levelId)?.nameAr ?? null) : null,
      studentStream: st?.streamId ? (n.streams.get(st.streamId)?.nameAr ?? null) : null,
      lesson: {
        contentId: r.c.contentId,
        slug: r.slug,
        title: r.title,
        unit: r.nodeTitle ?? null,
        subjectCode: subjectId ? (n.subjects.get(subjectId)?.code ?? null) : null,
        subject: subjectId ? (n.subjects.get(subjectId)?.nameAr ?? null) : null,
        level: levelId ? (n.levels.get(levelId)?.nameAr ?? null) : null,
        stream: r.streamId ? (n.streams.get(r.streamId)?.nameAr ?? null) : null,
        course: course ? { id: course.id, slug: course.slug, title: course.title } : null
      }
    })
  }
  const last = rows.at(-1)
  return { comments: out, next: last ? { at: last.c.createdAt.toISOString(), id: last.c.id } : (after ?? null) }
}

/** الحالة الحالية لتعليقات معروفة (لاكتشاف ردّ بشري أو رفض أو حذف حدث بعد الجلب) */
async function commentStates(db: Db, input: Record<string, unknown>) {
  const ids = (Array.isArray(input.commentIds) ? input.commentIds : []).slice(0, 200).map((v, i) => uuid(v, `commentIds.${i}`))
  if (!ids.length) return { states: [] }
  const rows = await db.select({ id: lessonComments.id, status: lessonComments.status, reply: lessonComments.reply, replyAuthor: lessonComments.replyAuthor }).from(lessonComments).where(inArray(lessonComments.id, ids))
  const found = new Map(rows.map((r) => [r.id, r]))
  return { states: ids.map((id) => { const r = found.get(id); return r ? { commentId: id, exists: true, status: r.status, replyAuthor: r.reply ? (r.replyAuthor ?? 'TEACHER') : null, reply: r.reply } : { commentId: id, exists: false, status: null, replyAuthor: null, reply: null } }) }
}

/** سياق الحصة: الملخص وبداية المحتوى النصي وآخر التعليقات المنشورة مع ردودها (بلا أسماء) */
async function lessonContext(db: Db, input: Record<string, unknown>) {
  const id = uuid(input.contentId, 'contentId')
  const [c] = await db.select({ c: content, nodeTitle: curriculumNodes.title }).from(content).leftJoin(curriculumNodes, eq(curriculumNodes.id, content.curriculumNodeId)).where(eq(content.id, id)).limit(1)
  if (!c) throw new AppError('NOT_FOUND')
  const course = await courseOfContent(db, id)
  const n = await names(db)
  const subjectId = c.c.subjectId ?? course?.subjectId ?? null
  const levelId = c.c.levelId ?? course?.levelId ?? null
  const recent = await db
    .select({ id: lessonComments.id, body: lessonComments.body, reply: lessonComments.reply, replyAuthor: lessonComments.replyAuthor, createdAt: lessonComments.createdAt })
    .from(lessonComments)
    .where(and(eq(lessonComments.contentId, id), eq(lessonComments.status, 'APPROVED')))
    .orderBy(desc(lessonComments.createdAt))
    .limit(15)
  return {
    contentId: id,
    slug: c.c.slug,
    title: c.c.title,
    type: c.c.type,
    unit: c.nodeTitle ?? null,
    topic: c.c.topic ?? null,
    summary: strip(c.c.summary, 1500) || null,
    bodyExcerpt: strip(c.c.body, 4000) || null,
    subject: subjectId ? (n.subjects.get(subjectId)?.nameAr ?? null) : null,
    level: levelId ? (n.levels.get(levelId)?.nameAr ?? null) : null,
    stream: c.c.streamId ? (n.streams.get(c.c.streamId)?.nameAr ?? null) : null,
    course: course ? { id: course.id, slug: course.slug, title: course.title } : null,
    recentComments: recent.map((r) => ({ commentId: r.id, body: r.body, reply: r.reply, replyAuthor: r.reply ? (r.replyAuthor ?? 'TEACHER') : null, createdAt: r.createdAt.toISOString() }))
  }
}

/** المعلومات الدراسية الضرورية فقط عن صاحب تعليق: المستوى والشعبة وعدد أسئلته في هذه الحصة */
async function studentContext(db: Db, key: string, input: Record<string, unknown>) {
  const id = uuid(input.commentId, 'commentId')
  const [c] = await db.select({ userId: lessonComments.userId, contentId: lessonComments.contentId }).from(lessonComments).where(eq(lessonComments.id, id)).limit(1)
  if (!c) throw new AppError('NOT_FOUND')
  const st = await studentOf(db, c.userId)
  const n = await names(db)
  const [{ count } = { count: 0 }] = await db.select({ count: sql<number>`count(*)::int` }).from(lessonComments).where(and(eq(lessonComments.userId, c.userId), eq(lessonComments.contentId, c.contentId)))
  return { studentRef: studentRefOf(key, c.userId), level: st?.levelId ? (n.levels.get(st.levelId)?.nameAr ?? null) : null, stream: st?.streamId ? (n.streams.get(st.streamId)?.nameAr ?? null) : null, questionsInThisLesson: count }
}

/** صورة التعليق (إن وُجدت) بصيغة base64 — يقرؤها Claude ويراها الأستاذ في لوحة NOVA Teacher */
async function commentImage(db: Db, input: Record<string, unknown>) {
  const id = uuid(input.commentId, 'commentId')
  const [row] = await db.select({ storageKey: files.storageKey, mimeType: files.mimeType, size: files.sizeBytes }).from(lessonComments).innerJoin(files, eq(files.id, lessonComments.imageFileId)).where(and(eq(lessonComments.id, id), sql`${files.deletedAt} IS NULL`)).limit(1)
  if (!row) throw new AppError('NOT_FOUND')
  const bytes = await storage().get(row.storageKey)
  return { commentId: id, mimeType: row.mimeType, sizeBytes: bytes.length, base64: bytes.toString('base64') }
}

/** نشر ردّ (أو تعديله). NOVA_TEACHER لا يكتب أبدًا فوق ردّ بشري. approve=true ينشر التعليق للجميع مع الرد. */
async function publishReply(db: Db, input: Record<string, unknown>) {
  const id = uuid(input.commentId, 'commentId')
  const reply = typeof input.reply === 'string' ? input.reply.trim() : ''
  if (reply.length < 2 || reply.length > REPLY_MAX) throw new AppError('VALIDATION', { field: 'reply' })
  const author = input.author === 'TEACHER' ? 'TEACHER' : 'NOVA_TEACHER'
  const [row] = await db.select({ c: lessonComments, title: content.title, slug: content.slug, workspaceId: content.workspaceId }).from(lessonComments).innerJoin(content, eq(content.id, lessonComments.contentId)).where(eq(lessonComments.id, id)).limit(1)
  if (!row) throw new AppError('NOT_FOUND')
  if (row.c.status === 'REJECTED') throw new AppError('VALIDATION', { field: 'status', reason: 'COMMENT_REJECTED' })
  const current = row.c.reply ? (row.c.replyAuthor ?? 'TEACHER') : null
  if (author === 'NOVA_TEACHER' && current === 'TEACHER') throw new AppError('COMMENT_HUMAN_REPLIED')
  const now = new Date()
  const approve = input.approve === true && row.c.status === 'PENDING'
  // تحديث مشروط: يمنع سباقًا يكتب فيه الأستاذ ردّه بين القراءة والكتابة
  const guard = author === 'NOVA_TEACHER' ? and(eq(lessonComments.id, id), or(sql`${lessonComments.reply} IS NULL`, eq(lessonComments.replyAuthor, 'NOVA_TEACHER'))) : eq(lessonComments.id, id)
  const updated = await db
    .update(lessonComments)
    .set({ reply, replyAuthor: author, repliedAt: now, ...(approve ? { status: 'APPROVED', moderatedAt: now } : {}) })
    .where(guard!)
    .returning({ id: lessonComments.id, status: lessonComments.status })
  if (!updated.length) throw new AppError('COMMENT_HUMAN_REPLIED')
  const firstReply = current === null
  if (firstReply) {
    const who = author === 'NOVA_TEACHER' ? 'الأستاذ الذكي' : 'الأستاذ'
    await notifyMany(db, [{ userId: row.c.userId, workspaceId: row.workspaceId, type: 'SYSTEM', title: `ردّ ${who} على سؤالك في «${row.title}»`, body: reply.slice(0, 140), link: `/student/lessons/${row.slug}`, meta: { kind: 'lesson_comment_reply', commentId: id, author } }])
  }
  return { commentId: id, status: updated[0]!.status, replyAuthor: author, repliedAt: now.toISOString(), notified: firstReply, edited: !firstReply }
}

/** سحب ردّ الأستاذ الذكي (لا يمسّ ردًّا بشريًّا) */
async function retractReply(db: Db, input: Record<string, unknown>) {
  const id = uuid(input.commentId, 'commentId')
  const r = await db.update(lessonComments).set({ reply: null, replyAuthor: null, repliedAt: null }).where(and(eq(lessonComments.id, id), eq(lessonComments.replyAuthor, 'NOVA_TEACHER'))).returning({ id: lessonComments.id })
  return { commentId: id, retracted: r.length === 1 }
}

/** المواد والدورات (لإعدادات «أين يُسمح للأستاذ الذكي بالرد») */
async function listScopes(db: Db) {
  const [subs, crs] = await Promise.all([db.select({ code: subjects.code, nameAr: subjects.nameAr }).from(subjects).orderBy(asc(subjects.sortOrder)), db.select({ id: courses.id, slug: courses.slug, title: courses.title }).from(courses).orderBy(desc(courses.createdAt)).limit(200)])
  return { subjects: subs, courses: crs }
}

export async function runTeacherTool(db: Db, key: string, tool: string, input: Record<string, unknown>): Promise<unknown> {
  switch (tool as TeacherTool) {
    case 'ping':
      return { ok: true, serverTime: new Date().toISOString() }
    case 'list_new_comments':
      return listNewComments(db, key, input)
    case 'comment_states':
      return commentStates(db, input)
    case 'lesson_context':
      return lessonContext(db, input)
    case 'student_context':
      return studentContext(db, key, input)
    case 'comment_image':
      return commentImage(db, input)
    case 'publish_reply':
      return publishReply(db, input)
    case 'retract_reply':
      return retractReply(db, input)
    case 'list_scopes':
      return listScopes(db)
    default:
      throw new AppError('NOT_FOUND')
  }
}
