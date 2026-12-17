import { Shuffle } from 'lucide-react'
import { ScopeRequestDecision } from '@/components/student/scope-request-decision'
import { EmptyState } from '@/components/ui/misc'
import { formatDateTime } from '@/lib/utils'
import { getCurrentActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { listScopeRequests } from '@/server/services/student-scope.service'

export const dynamic = 'force-dynamic'

/** طلبات تغيير المستوى/الشعبة: يتصل بالتلميذ إن لزم، ثم يؤكّد أو يرفض بسبب */
export default async function ExecScopePage() {
  const actor = (await getCurrentActor())!
  const pending = await listScopeRequests(await getDb(), actor, 'PENDING')
  return (
    <div className="space-y-3">
      <h1 className="flex items-center gap-2 text-lg font-bold">
        <Shuffle className="size-5 text-primary" /> طلبات تغيير الشعبة ({pending.length})
      </h1>
      {pending.length === 0 ? (
        <EmptyState icon={Shuffle} title="لا طلبات معلّقة" />
      ) : (
        <ul className="space-y-2">
          {pending.map((r) => (
            <li key={r.id} className="space-y-2 rounded-xl border bg-card p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{r.studentName}</span>
                {r.phone ? (
                  <a href={`tel:${r.phone}`} className="font-mono text-xs text-primary" dir="ltr">
                    {r.phone}
                  </a>
                ) : null}
                <span className="ms-auto text-xs text-muted-foreground">{formatDateTime(r.createdAt)}</span>
              </div>
              <p>
                <span className="text-muted-foreground">{r.fromLabel ?? '—'}</span> ← <span className="font-semibold">{r.toLabel}</span>
              </p>
              {r.reason ? <p className="text-xs text-muted-foreground">السبب: {r.reason}</p> : null}
              <ScopeRequestDecision id={r.id} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
