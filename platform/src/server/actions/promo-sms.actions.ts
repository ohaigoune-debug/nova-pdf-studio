'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireRole } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { failValidation, runAction, type ActionResult } from '@/server/lib/action-result'
import { writeAudit } from '@/server/lib/audit'
import { clearBulkSmsKey, saveBulkSmsKey } from '@/server/lib/sms'
import { addOptOut, previewPromo, sendPromo, sendPromoTest, type PromoPreview } from '@/server/services/promo-sms.service'

const audienceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ALL') }),
  z.object({ kind: z.literal('COURSE'), courseId: z.string().uuid() }),
  z.object({ kind: z.literal('STREAM'), streamId: z.string().uuid() })
])
const textSchema = z.string().trim().min(5, 'النص قصير جداً').max(600, 'النص طويل جداً')

export async function saveBulkKeyAction(_prev: ActionResult<{ hint: string }> | null, fd: FormData): Promise<ActionResult<{ hint: string }>> {
  const parsed = z.object({ apiKey: z.string().trim().min(8, 'أدخل التوكن كاملاً').max(400) }).safeParse({ apiKey: fd.get('apiKey') ?? '' })
  if (!parsed.success) return failValidation(parsed.error)
  const result = await runAction(async () => {
    const actor = await requireRole('SUPER_ADMIN')
    const db = await getDb()
    const r = await saveBulkSmsKey(db, parsed.data.apiKey)
    await writeAudit(db, { actorUserId: actor.userId, workspaceId: null, action: 'settings.sms_bulk_key', entityType: 'settings', entityId: null, newValue: { hint: r.hint } })
    return r
  })
  if (result.ok) revalidatePath('/admin/promo-sms')
  return result
}

export async function clearBulkKeyAction(): Promise<ActionResult> {
  const result = await runAction(async () => {
    const actor = await requireRole('SUPER_ADMIN')
    const db = await getDb()
    await clearBulkSmsKey(db)
    await writeAudit(db, { actorUserId: actor.userId, workspaceId: null, action: 'settings.sms_bulk_key.clear', entityType: 'settings', entityId: null })
    return undefined
  })
  if (result.ok) revalidatePath('/admin/promo-sms')
  return result
}

export async function previewPromoAction(input: { audience: z.infer<typeof audienceSchema>; text: string }): Promise<ActionResult<PromoPreview>> {
  const parsed = z.object({ audience: audienceSchema, text: z.string().max(600) }).safeParse(input)
  if (!parsed.success) return failValidation(parsed.error)
  return runAction(async () => {
    await requireRole('SUPER_ADMIN')
    return previewPromo(await getDb(), parsed.data.audience, parsed.data.text)
  })
}

export async function testPromoAction(input: { phone: string; text: string }): Promise<ActionResult> {
  const parsed = z.object({ phone: z.string().trim().min(9).max(20), text: textSchema }).safeParse(input)
  if (!parsed.success) return failValidation(parsed.error)
  return runAction(async () => {
    await requireRole('SUPER_ADMIN')
    await sendPromoTest(await getDb(), parsed.data.phone, parsed.data.text)
    return undefined
  })
}

export async function sendPromoAction(input: { audience: z.infer<typeof audienceSchema>; text: string; expectedRecipients: number }): Promise<ActionResult<{ recipients: number; chunks: number }>> {
  const parsed = z.object({ audience: audienceSchema, text: textSchema, expectedRecipients: z.number().int().min(1) }).safeParse(input)
  if (!parsed.success) return failValidation(parsed.error)
  return runAction(async () => {
    const actor = await requireRole('SUPER_ADMIN')
    const db = await getDb()
    const r = await sendPromo(db, parsed.data)
    await writeAudit(db, { actorUserId: actor.userId, workspaceId: null, action: 'promo_sms.send', entityType: 'settings', entityId: null, newValue: { audience: parsed.data.audience, recipients: r.recipients, chars: parsed.data.text.length } })
    return r
  })
}

export async function addOptOutAction(input: { phone: string }): Promise<ActionResult> {
  const parsed = z.object({ phone: z.string().trim().min(9).max(20) }).safeParse(input)
  if (!parsed.success) return failValidation(parsed.error)
  return runAction(async () => {
    await requireRole('SUPER_ADMIN')
    await addOptOut(await getDb(), parsed.data.phone)
    return undefined
  })
}
