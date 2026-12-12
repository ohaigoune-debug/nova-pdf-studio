'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireRole } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { failValidation, runAction, type ActionResult } from '@/server/lib/action-result'
import { dismissWhatsNew, setWhatsNewEnabled } from '@/server/services/whats-new.service'

/** التلميذ: أغلق نافذة «جديد» أو دخل أحد عناصرها — تُعلَّم مقروءة */
export async function dismissWhatsNewAction(ids: string[]): Promise<ActionResult> {
  const parsed = z.array(z.string().uuid()).max(50).safeParse(ids)
  if (!parsed.success) return failValidation(parsed.error)
  return runAction(async () => {
    await dismissWhatsNew(await getDb(), await requireRole('STUDENT'), parsed.data)
    return undefined
  })
}

/** المشرف: تشغيل نافذة «جديد منذ آخر زيارة» أو إيقافها */
export async function saveWhatsNewAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const r = await runAction(async () => {
    await setWhatsNewEnabled(await getDb(), await requireRole('SUPER_ADMIN'), fd.get('on') === 'on')
    return undefined
  })
  if (r.ok) revalidatePath('/admin/settings/student-menu')
  return r
}
