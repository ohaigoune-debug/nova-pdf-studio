import { notFound, redirect } from 'next/navigation'
import { getCurrentActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { userIdByPhone } from '@/server/services/exec.service'

export const dynamic = 'force-dynamic'

/** من رقم (مكالمة واردة، مهمة آلية) إلى ملف صاحبه؛ رقم بلا حساب ولا طلب ⇒ البحث في الطلبات */
export default async function ExecPhoneFile({ params }: { params: Promise<{ phone: string }> }) {
  const actor = (await getCurrentActor())!
  const phone = decodeURIComponent((await params).phone).slice(0, 20)
  const id = await userIdByPhone(await getDb(), actor, phone)
  if (id) redirect(`/exec/students/${id}`)
  if (!/^[0-9+ ]+$/.test(phone)) notFound()
  redirect(`/exec/calls?tab=search&q=${encodeURIComponent(phone)}`)
}
