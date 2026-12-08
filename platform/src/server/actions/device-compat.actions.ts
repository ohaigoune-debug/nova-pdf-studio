'use server'

import { headers } from 'next/headers'
import { z } from 'zod'
import { requireRole } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { failValidation, runAction, type ActionResult } from '@/server/lib/action-result'
import { checkRateLimit } from '@/server/lib/rate-limit'
import { COMPAT_FAIL_REASONS, compatEmbed, recordCompatCheck, type CompatEmbed } from '@/server/services/device-compat.service'

/** رابط الفيديو التجريبي الموقّع لهذا التلميذ (يُجدَّد عند الإعادة) */
export async function compatEmbedAction(): Promise<ActionResult<CompatEmbed | null>> {
  return runAction(async () => {
    const actor = await requireRole('STUDENT')
    const db = await getDb()
    await checkRateLimit(db, { scope: 'compat-embed', subject: actor.userId, limit: 30, windowSeconds: 3600 })
    return compatEmbed(db, actor)
  })
}

/** يسجّل نتيجة الفحص (المتصفح يبلّغ؛ والقفل الحقيقي في الخادم يعتمد على أن يوجد فحص ناجح لنفس الجهاز) */
export async function recordCompatAction(input: { passed: boolean; reason?: (typeof COMPAT_FAIL_REASONS)[number] | null; playSeconds?: number | null }): Promise<ActionResult<{ saved: true }>> {
  const parsed = z.object({ passed: z.boolean(), reason: z.enum(COMPAT_FAIL_REASONS).nullish(), playSeconds: z.number().min(0).max(9999).nullish() }).strict().safeParse(input)
  if (!parsed.success) return failValidation(parsed.error)
  return runAction(async () => {
    const actor = await requireRole('STUDENT')
    const db = await getDb()
    await checkRateLimit(db, { scope: 'compat-record', subject: actor.userId, limit: 40, windowSeconds: 3600 })
    const userAgent = (await headers()).get('user-agent') ?? 'unknown'
    await recordCompatCheck(db, actor, { userAgent, ...parsed.data })
    return { saved: true as const }
  })
}
