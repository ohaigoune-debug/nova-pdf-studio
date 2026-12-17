import { ChevronLeft, Search } from 'lucide-react'
import Link from 'next/link'
import { KIND_AR } from '@/components/support/labels'
import { TicketStatusBadge } from '@/components/support/ticket-thread'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn, formatDateTime } from '@/lib/utils'
import { getCurrentActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import type { SupportKind, SupportStatus } from '@/server/db/schema/enums'
import { listTicketsAdmin, supportStats } from '@/server/services/support.service'

export const dynamic = 'force-dynamic'

const FILTERS: { key: string; label: string; status: SupportStatus | null }[] = [
  { key: 'open', label: 'مفتوحة', status: 'OPEN' },
  { key: 'progress', label: 'قيد المعالجة', status: 'IN_PROGRESS' },
  { key: 'waiting', label: 'بانتظار التلميذ', status: 'WAITING_USER' },
  { key: 'all', label: 'الكل', status: null }
]

/** «الشكاوى»: يقرأ ويردّ ويغلق. الشكوى عن أستاذ لا تظهر هنا أصلًا (للمشرف العام وحده — الخدمة تحجبها). */
export default async function ExecSupportPage({ searchParams }: { searchParams: Promise<{ f?: string; q?: string }> }) {
  const actor = (await getCurrentActor())!
  const sp = await searchParams
  const filter = FILTERS.find((x) => x.key === sp.f) ?? FILTERS[0]!
  const q = (sp.q ?? '').trim().slice(0, 60)
  const db = await getDb()
  const [stats, tickets] = await Promise.all([supportStats(db, actor), listTicketsAdmin(db, actor, { status: filter.status, q: q || null })])
  const countOf: Record<string, number> = { open: stats.open, progress: stats.inProgress, waiting: stats.waiting, all: stats.total }
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-4 gap-1 rounded-xl border bg-card p-1 text-xs font-semibold">
        {FILTERS.map((x) => (
          <Link key={x.key} href={`/exec/support?f=${x.key}`} className={cn('rounded-lg py-2 text-center', filter.key === x.key ? 'bg-primary text-primary-foreground' : 'text-muted-foreground')}>
            {x.label}
            <span className="block tabular">{countOf[x.key]}</span>
          </Link>
        ))}
      </div>
      <form className="flex gap-2" action="/exec/support">
        <input type="hidden" name="f" value={filter.key} />
        <Input name="q" defaultValue={q} type="search" placeholder="الموضوع أو رقم التذكرة" className="h-11" />
        <Button type="submit" variant="secondary" className="h-11 shrink-0" aria-label="بحث">
          <Search className="size-4" />
        </Button>
      </form>
      {tickets.length === 0 ? (
        <p className="rounded-xl border border-dashed bg-card p-6 text-center text-sm text-muted-foreground">لا شكاوى هنا.</p>
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {tickets.map((t) => (
            <li key={t.id}>
              <Link href={`/exec/support/${t.id}`} className="flex items-center gap-3 p-3 active:bg-muted">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[11px] text-muted-foreground" dir="ltr">
                      #{t.number}
                    </span>
                    <TicketStatusBadge status={t.status} />
                    <span className="text-[11px] text-muted-foreground">{KIND_AR[t.kind as SupportKind] ?? t.kind}</span>
                  </div>
                  <p className="truncate font-semibold">{t.subject}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {t.ownerName} · {formatDateTime(t.lastMessageAt)} · {t.messages} رسالة
                  </p>
                </div>
                <ChevronLeft className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
