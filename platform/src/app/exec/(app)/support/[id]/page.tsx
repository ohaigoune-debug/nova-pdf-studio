import { notFound } from 'next/navigation'
import { TicketThread } from '@/components/support/ticket-thread'
import { getCurrentActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { isAppError } from '@/server/lib/errors'
import { getTicket } from '@/server/services/support.service'

export const dynamic = 'force-dynamic'

/** تذكرة واحدة: الرسائل، الردّ (أو ملاحظة داخلية)، وتغيير الحالة. بلا إسناد ولا إيقاف المساعد (للمشرف). */
export default async function ExecTicketPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = (await getCurrentActor())!
  const { id } = await params
  let view
  try {
    view = await getTicket(await getDb(), actor, id)
  } catch (err) {
    if (isAppError(err)) notFound()
    throw err
  }
  return <TicketThread view={view} currentUserId={actor.userId} backHref="/exec/support" aiControls={false} />
}
