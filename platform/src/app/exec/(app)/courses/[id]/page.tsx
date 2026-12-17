import { ArrowRight, KeyRound } from 'lucide-react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ManualEnrollDialog } from '@/components/courses/course-admin'
import { Badge } from '@/components/ui/badge'
import { formatDate } from '@/lib/utils'
import { getCurrentActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { isAppError } from '@/server/lib/errors'
import { execCourse } from '@/server/services/exec.service'

export const dynamic = 'force-dynamic'

const ENR_STATUS_AR: Record<string, string> = { ACTIVE: 'مفعّلة', EXPIRED: 'انتهت', REVOKED: 'أُلغيت' }
const SOURCE_AR: Record<string, string> = { BOOK_ORDER: 'طلب كتاب', MANUAL: 'يدوي', GIFT: 'هدية', CLAIM: 'مطالبة', CODE: 'كود', ONLINE_PAYMENT: 'دفع إلكتروني', POS: 'نقطة بيع' }

/** دورة واحدة: «تفعيل يدوي» لتلميذ (بحث بالهاتف أو الاسم)، وأكوادها، وقائمة مشتركيها */
export default async function ExecCoursePage({ params }: { params: Promise<{ id: string }> }) {
  const actor = (await getCurrentActor())!
  const { id } = await params
  let c
  try {
    c = await execCourse(await getDb(), actor, id)
  } catch (e) {
    if (isAppError(e)) notFound()
    throw e
  }
  return (
    <div className="space-y-4">
      <Link href="/exec/courses" className="inline-flex items-center gap-1 text-sm text-muted-foreground">
        <ArrowRight className="size-4" /> الدورات
      </Link>
      <div className="space-y-1">
        <h1 className="text-lg font-bold leading-snug">{c.title}</h1>
        <p className="text-sm text-muted-foreground">
          {c.active} مشترك فعّال{c.accessEndsOn ? ` · الاشتراك حتى ${c.accessEndsOn}` : ''}
        </p>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <ManualEnrollDialog courseId={c.id} defaultExpiresOn={c.accessEndsOn} />
        <Link href={`/exec/courses/codes?course=${c.id}`} className="flex h-10 items-center justify-center gap-2 rounded-md border text-sm font-semibold">
          <KeyRound className="size-4" /> أكواد هذه الدورة
        </Link>
      </div>
      {c.enrollments.length === 0 ? (
        <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">لا مشتركين بعد.</p>
      ) : (
        <ul className="divide-y rounded-xl border bg-card text-sm">
          {c.enrollments.map((e) => (
            <li key={e.id}>
              <Link href={`/exec/students/${e.userId}`} className="flex flex-wrap items-center gap-2 p-3 active:bg-muted">
                <span className="font-semibold">{e.fullName}</span>
                <Badge variant={e.status === 'ACTIVE' ? 'success' : 'muted'}>{ENR_STATUS_AR[e.status] ?? e.status}</Badge>
                <span className="text-xs text-muted-foreground">{SOURCE_AR[e.source] ?? e.source}</span>
                <span className="ms-auto text-xs text-muted-foreground" dir="ltr">
                  {e.phone ?? ''}
                </span>
                <span className="w-full text-[11px] text-muted-foreground">
                  {formatDate(e.activatedAt)}
                  {e.expiresAt ? ` ← ${formatDate(e.expiresAt)}` : ''}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
