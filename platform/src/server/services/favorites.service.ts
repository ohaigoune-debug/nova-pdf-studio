import { and, eq, inArray } from 'drizzle-orm'
import type { Db } from '@/server/db/connect'
import { lessonFavorites } from '@/server/db/schema'
import type { Actor } from '@/server/lib/actor'
import { AppError } from '@/server/lib/errors'
import { resolveMediaAccess } from './media.service'

/**
 * مفضلة التلميذ (10 ديسمبر 2026): قلب على الدرس أو الملف. لا يُضاف إلا ما يحقّ له مشاهدته الآن
 * (نفس فحص الوصول للوسائط)، والحذف يُسمح به دائمًا حتى بعد انتهاء الاشتراك.
 */
export async function toggleLessonFavorite(db: Db, actor: Actor, contentId: string): Promise<{ favorite: boolean }> {
  if (actor.role !== 'STUDENT' || !actor.studentId) throw new AppError('FORBIDDEN')
  const [existing] = await db
    .select({ id: lessonFavorites.id })
    .from(lessonFavorites)
    .where(and(eq(lessonFavorites.userId, actor.userId), eq(lessonFavorites.contentId, contentId)))
    .limit(1)
  if (existing) {
    await db.delete(lessonFavorites).where(eq(lessonFavorites.id, existing.id))
    return { favorite: false }
  }
  await resolveMediaAccess(db, actor, contentId)
  await db.insert(lessonFavorites).values({ userId: actor.userId, contentId }).onConflictDoNothing()
  return { favorite: true }
}

/** أيّ هذه العناصر في مفضلة التلميذ */
export async function favoriteIdsFor(db: Db, actor: Actor, contentIds: readonly string[]): Promise<Set<string>> {
  if (!contentIds.length) return new Set()
  const rows = await db
    .select({ contentId: lessonFavorites.contentId })
    .from(lessonFavorites)
    .where(and(eq(lessonFavorites.userId, actor.userId), inArray(lessonFavorites.contentId, [...contentIds])))
  return new Set(rows.map((r) => r.contentId))
}
