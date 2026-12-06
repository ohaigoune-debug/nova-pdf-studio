'use server'

import { revalidatePath } from 'next/cache'
import { requireRole } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { runAction, type ActionResult } from '@/server/lib/action-result'
import { setWebkitVideoBlock } from '@/server/services/web-video-policy.service'

/** المشرف: منع فيديو Bunny في Safari ومتصفحات الآيفون (يُوقَف بعد تفعيل FairPlay) */
export async function saveWebkitVideoBlockAction(_prev: ActionResult | null, fd: FormData): Promise<ActionResult> {
  const enabled = fd.get('enabled') === 'on'
  const r = await runAction(async () => {
    await setWebkitVideoBlock(await getDb(), await requireRole('SUPER_ADMIN'), enabled)
    return undefined
  })
  if (r.ok) revalidatePath('/admin/settings/apps')
  return r
}
