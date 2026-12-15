/**
 * ما تحت فيديو الحصة (قرار المالك 2026-10-24):
 *  - اختبار QCM مرتبط بالحصة: الأستاذ يختاره، فيُستهدف تلقائياً بأفواج الحصة؛ التلميذ يراه زرّاً تحت الفيديو.
 *  - تعليقات: التلميذ يكتب ⇒ PENDING ولا يراه غيره؛ الأستاذ يوافق (مع ردّ اختياري) أو يرفض. لا شيء يمرّ عشوائياً.
 */
import { and, desc, eq, isNull, or, sql } from 'drizzle-orm'
import type { Db } from '@/server/db/connect'
import { createHash } from 'node:crypto'
import { content, contentTargets, files, lessonComments, lessonQuizzes, profiles, quizTargets, quizzes, teachers } from '@/server/db/schema'
import { newStorageKey, signFileUrl, storage } from '@/server/lib/storage'
import { assertRole, type Actor } from '@/server/lib/actor'
import { writeAudit } from '@/server/lib/audit'
import { AppError, assertUuid } from '@/server/lib/errors'
import { getContentForStudent } from './content.service'
import { notifyMany } from './notifications.service'
import { assertStudentQuizAccess } from './quizzes.service'

const COMMENT_MAX = 1000
/** صورة التعليق: تُصغَّر في المتصفح قبل الرفع، فالحد هنا للاحتياط */
export const COMMENT_IMAGE_MAX_BYTES = 6 * 1024 * 1024
export const COMMENT_IMAGE_MIME = ['image/jpeg', 'image/png', 'image/webp'] as const
const COMMENT_IMAGES_PER_DAY = 6

export interface CommentImageInput {
  name: string
  mimeType: string
  bytes: Buffer
}

/** التحقق من أن البايتات صورة فعلًا (التوقيع السحري) لا امتدادًا مزوّرًا */
function sniffImage(b: Buffer): (typeof COMMENT_IMAGE_MIME)[number] | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (b.length > 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  return null
}

async function teacherContent(db: Db, actor: Actor, contentId: string) {
  assertRole(actor, 'TEACHER', 'SUPER_ADMIN')
  assertUuid(contentId, 'CONTENT_NOT_FOUND')
  const [c] = await db.select().from(content).where(and(eq(content.id, contentId), isNull(content.deletedAt))).limit(1)
  if (!c) throw new AppError('CONTENT_NOT_FOUND')
  if (actor.role === 'TEACHER' && c.workspaceId !== actor.workspaceId) throw new AppError('CONTENT_NOT_FOUND')
  return c
}

/* ───────────── QCM ───────────── */

/** الأستاذ يربط اختباراً بالحصة (null = فكّ الربط). الاختبار يُستهدف بأفواج الحصة كي يصل إليه من يرى الحصة. */
export async function setLessonQuiz(db: Db, actor: Actor, contentId: string, quizId: string | null): Promise<void> {
  const c = await teacherContent(db, actor, contentId)
  if (!quizId) {
    await db.delete(lessonQuizzes).where(eq(lessonQuizzes.contentId, c.id))
    return
  }
  assertUuid(quizId, 'QUIZ_NOT_FOUND')
  const [q] = await db.select({ id: quizzes.id, workspaceId: quizzes.workspaceId, isPublic: quizzes.isPublic }).from(quizzes).where(eq(quizzes.id, quizId)).limit(1)
  if (!q) throw new AppError('QUIZ_NOT_FOUND')
  if (actor.role === 'TEACHER' && q.workspaceId !== actor.workspaceId) throw new AppError('QUIZ_NOT_FOUND')
  await db.insert(lessonQuizzes).values({ contentId: c.id, quizId: q.id }).onConflictDoUpdate({ target: lessonQuizzes.contentId, set: { quizId: q.id, createdAt: new Date() } })
  if (!q.isPublic) {
    const groupsOfLesson = (await db.select({ groupId: contentTargets.groupId }).from(contentTargets).where(eq(contentTargets.contentId, c.id))).map((r) => r.groupId).filter((g): g is string => Boolean(g))
    const existing = new Set((await db.select({ groupId: quizTargets.groupId }).from(quizTargets).where(eq(quizTargets.quizId, q.id))).map((r) => r.groupId))
    const missing = groupsOfLesson.filter((g) => !existing.has(g))
    if (missing.length) await db.insert(quizTargets).values(missing.map((groupId) => ({ quizId: q.id, groupId })))
  }
  await writeAudit(db, { actorUserId: actor.userId, workspaceId: c.workspaceId, action: 'lesson.quiz_set', entityType: 'content', entityId: c.id, newValue: { quizId: q.id } })
}

export async function lessonQuizForTeacher(db: Db, actor: Actor, contentId: string): Promise<string | null> {
  const c = await teacherContent(db, actor, contentId)
  const [r] = await db.select({ quizId: lessonQuizzes.quizId }).from(lessonQuizzes).where(eq(lessonQuizzes.contentId, c.id)).limit(1)
  return r?.quizId ?? null
}

/** اختبار الحصة للتلميذ إن كان منشوراً ومتاحاً له؛ وإلا null */
export async function lessonQuizForStudent(db: Db, actor: Actor, contentId: string): Promise<{ id: string; title: string; questions: number } | null> {
  const [r] = await db.select({ quizId: lessonQuizzes.quizId, title: quizzes.title }).from(lessonQuizzes).innerJoin(quizzes, eq(quizzes.id, lessonQuizzes.quizId)).where(eq(lessonQuizzes.contentId, contentId)).limit(1)
  if (!r || !actor.studentId) return null
  try {
    await assertStudentQuizAccess(db, actor.studentId, r.quizId)
  } catch {
    return null
  }
  const [n] = await db.select({ n: sql<number>`(select count(*)::int from questions q where q.quiz_id = ${r.quizId})` }).from(quizzes).where(eq(quizzes.id, r.quizId)).limit(1)
  return { id: r.quizId, title: r.title, questions: n?.n ?? 0 }
}

/* ───────────── التعليقات ───────────── */

export interface LessonCommentView {
  id: string
  body: string
  status: string
  reply: string | null
  /** TEACHER أو NOVA_TEACHER — الواجهة تعرض «الأستاذ الذكي — NOVA Teacher» مميَّزًا عن ردّ الأستاذ */
  replyAuthor: string | null
  /** رابط موقّع (10 دقائق) لصورة التعليق إن وُجدت */
  imageUrl: string | null
  authorName: string
  mine: boolean
  createdAt: Date
}

/** تعليقات الحصة كما يراها التلميذ: الموافَق عليها + تعليقاته هو (مع حالتها) */
export async function listLessonComments(db: Db, actor: Actor, contentId: string): Promise<LessonCommentView[]> {
  assertUuid(contentId, 'CONTENT_NOT_FOUND')
  const rows = await db
    .select({ c: lessonComments, name: profiles.fullName })
    .from(lessonComments)
    .leftJoin(profiles, eq(profiles.userId, lessonComments.userId))
    .where(and(eq(lessonComments.contentId, contentId), or(eq(lessonComments.status, 'APPROVED'), eq(lessonComments.userId, actor.userId))))
    .orderBy(desc(lessonComments.createdAt))
    .limit(100)
  return rows.map((r) => ({ id: r.c.id, body: r.c.body, status: r.c.status, reply: r.c.reply, replyAuthor: r.c.reply ? (r.c.replyAuthor ?? 'TEACHER') : null, imageUrl: r.c.imageFileId ? signFileUrl(r.c.imageFileId) : null, authorName: r.name ?? '—', mine: r.c.userId === actor.userId, createdAt: r.c.createdAt }))
}

/** التلميذ يعلّق على حصة يصل إليها ⇒ PENDING + إشعار لأستاذ الحصة */
export async function addLessonComment(db: Db, actor: Actor, slug: string, body: string, image?: CommentImageInput | null): Promise<{ id: string }> {
  const item = await getContentForStudent(db, actor, slug)
  const typed = body.trim()
  // مع صورة يكفي التعليق القصير أو الفارغ (يُكتب له نص افتراضي)
  const text = typed || (image ? 'صورة مرفقة' : '')
  if ((!image && text.length < 2) || text.length > COMMENT_MAX) throw new AppError('VALIDATION', { field: 'body' })
  const [recent] = await db.select({ n: sql<number>`count(*)::int` }).from(lessonComments).where(and(eq(lessonComments.userId, actor.userId), sql`${lessonComments.createdAt} > now() - interval '10 minutes'`))
  if ((recent?.n ?? 0) >= 5) throw new AppError('RATE_LIMITED')
  const [c] = await db.select({ workspaceId: content.workspaceId, authorUserId: content.authorUserId }).from(content).where(eq(content.id, item.id)).limit(1)
  let imageFileId: string | null = null
  if (image) {
    if (image.bytes.length === 0 || image.bytes.length > COMMENT_IMAGE_MAX_BYTES) throw new AppError('FILE_TOO_LARGE')
    const mime = sniffImage(image.bytes)
    if (!mime) throw new AppError('FILE_TYPE_NOT_ALLOWED')
    const [today] = await db.select({ n: sql<number>`count(*)::int` }).from(lessonComments).where(and(eq(lessonComments.userId, actor.userId), sql`${lessonComments.imageFileId} IS NOT NULL`, sql`${lessonComments.createdAt} > now() - interval '1 day'`))
    if ((today?.n ?? 0) >= COMMENT_IMAGES_PER_DAY) throw new AppError('RATE_LIMITED')
    const key = newStorageKey(c?.workspaceId ?? null, mime.split('/')[1]!.replace('jpeg', 'jpg'))
    await storage().put(key, image.bytes)
    const [f] = await db
      .insert(files)
      .values({ workspaceId: c?.workspaceId ?? null, ownerUserId: actor.userId, bucket: 'private', storageKey: key, originalName: `comment-image.${mime.split('/')[1]}`, mimeType: mime, sizeBytes: image.bytes.length, checksum: createHash('sha256').update(image.bytes).digest('hex') })
      .returning({ id: files.id })
    imageFileId = f!.id
  }
  const [row] = await db.insert(lessonComments).values({ contentId: item.id, userId: actor.userId, body: text, imageFileId }).returning({ id: lessonComments.id })
  const teacherUsers = c?.workspaceId ? (await db.select({ userId: teachers.userId }).from(teachers).where(eq(teachers.workspaceId, c.workspaceId))).map((t) => t.userId) : []
  const targets = [...new Set([...(c?.authorUserId ? [c.authorUserId] : []), ...teacherUsers])]
  if (targets.length) await notifyMany(db, targets.map((userId) => ({ userId, workspaceId: c?.workspaceId ?? null, type: 'SYSTEM' as const, title: `تعليق جديد بانتظار موافقتك — ${item.title}`, body: `${actor.fullName}: ${imageFileId ? '📷 ' : ''}${text.slice(0, 120)}`, link: '/teacher/comments' })))
  return { id: row!.id }
}

export interface PendingComment {
  id: string
  body: string
  /** ردّ الأستاذ الذكي إن سبق الموافقة (يراه الأستاذ قبل النشر) */
  reply: string | null
  replyAuthor: string | null
  imageUrl: string | null
  authorName: string
  contentTitle: string
  contentSlug: string
  createdAt: Date
}

/** تعليقات تنتظر موافقة الأستاذ (مساحته) أو المشرف (الكل) */
export async function listPendingComments(db: Db, actor: Actor): Promise<PendingComment[]> {
  assertRole(actor, 'TEACHER', 'SUPER_ADMIN')
  const rows = await db
    .select({ id: lessonComments.id, body: lessonComments.body, reply: lessonComments.reply, replyAuthor: lessonComments.replyAuthor, imageFileId: lessonComments.imageFileId, authorName: profiles.fullName, contentTitle: content.title, contentSlug: content.slug, createdAt: lessonComments.createdAt })
    .from(lessonComments)
    .innerJoin(content, eq(content.id, lessonComments.contentId))
    .leftJoin(profiles, eq(profiles.userId, lessonComments.userId))
    .where(and(eq(lessonComments.status, 'PENDING'), actor.role === 'TEACHER' ? eq(content.workspaceId, actor.workspaceId!) : undefined))
    .orderBy(lessonComments.createdAt)
    .limit(200)
  return rows.map(({ imageFileId, ...r }) => ({ ...r, imageUrl: imageFileId ? signFileUrl(imageFileId) : null, authorName: r.authorName ?? '—' }))
}

export async function pendingCommentsCount(db: Db, actor: Actor): Promise<number> {
  return (await listPendingComments(db, actor)).length
}

/** الأستاذ يوافق (مع ردّ اختياري) أو يرفض؛ صاحب التعليق يُخطر */
export async function moderateLessonComment(db: Db, actor: Actor, commentId: string, decision: 'APPROVED' | 'REJECTED', reply?: string | null): Promise<void> {
  assertRole(actor, 'TEACHER', 'SUPER_ADMIN')
  assertUuid(commentId, 'NOT_FOUND')
  const [row] = await db.select({ c: lessonComments, workspaceId: content.workspaceId, title: content.title, slug: content.slug }).from(lessonComments).innerJoin(content, eq(content.id, lessonComments.contentId)).where(eq(lessonComments.id, commentId)).limit(1)
  if (!row) throw new AppError('NOT_FOUND')
  if (actor.role === 'TEACHER' && row.workspaceId !== actor.workspaceId) throw new AppError('NOT_FOUND')
  // ردّ مكتوب ⇒ ردّ بشري يحلّ محلّ أي ردّ سابق. ردّ فارغ ⇒ يبقى ردّ الأستاذ الذكي إن وُجد (الموافقة لا تمحوه).
  const human = reply?.trim().slice(0, COMMENT_MAX) || null
  const now = new Date()
  const keepNova = !human && row.c.replyAuthor === 'NOVA_TEACHER' && decision === 'APPROVED'
  const replyPatch = human ? { reply: human, replyAuthor: 'TEACHER', repliedAt: now } : keepNova ? {} : { reply: null, replyAuthor: null, repliedAt: null }
  await db.update(lessonComments).set({ status: decision, ...replyPatch, moderatedByUserId: actor.userId, moderatedAt: now }).where(eq(lessonComments.id, commentId))
  if (decision === 'APPROVED') await notifyMany(db, [{ userId: row.c.userId, workspaceId: row.workspaceId, type: 'SYSTEM', title: `نُشر تعليقك على «${row.title}»`, body: human ? `ردّ الأستاذ: ${human.slice(0, 140)}` : null, link: `/student/lessons/${row.slug}` }])
  await writeAudit(db, { actorUserId: actor.userId, workspaceId: row.workspaceId, action: 'lesson.comment_moderate', entityType: 'lesson_comment', entityId: commentId, newValue: { decision } })
}

