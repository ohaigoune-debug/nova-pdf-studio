'use server'

import { z } from 'zod'
import { requireRole } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { failValidation, runAction, type ActionResult } from '@/server/lib/action-result'
import { toggleLessonFavorite } from '@/server/services/favorites.service'

/** التلميذ: قلب الدرس — يضيفه إلى المفضلة أو يزيله */
export async function toggleLessonFavoriteAction(contentId: string): Promise<ActionResult<{ favorite: boolean }>> {
  const parsed = z.string().uuid().safeParse(contentId)
  if (!parsed.success) return failValidation(parsed.error)
  return runAction(async () => toggleLessonFavorite(await getDb(), await requireRole('STUDENT'), parsed.data))
}
