import { ChevronLeft, Search } from 'lucide-react'
import Link from 'next/link'
import { UserStatusBadge } from '@/components/domain/status-badges'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { formatDate } from '@/lib/utils'
import { getCurrentActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { listAllStudents } from '@/server/services/admin.service'

export const dynamic = 'force-dynamic'

/** «التلاميذ»: بحث بالهاتف أو الاسم أو البريد، ثم ملف التلميذ (دوراته، طلباته، كل اتصال به، التعطيل) */
export default async function ExecStudentsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const actor = (await getCurrentActor())!
  const q = ((await searchParams).q ?? '').trim().slice(0, 60)
  const rows = await listAllStudents(await getDb(), actor, { search: q || undefined, limit: q ? 100 : 40 })
  return (
    <div className="space-y-4">
      <form className="flex gap-2" action="/exec/students">
        <Input name="q" defaultValue={q} type="search" placeholder="الهاتف أو الاسم أو البريد" className="h-12 text-base" />
        <Button type="submit" className="h-12 shrink-0" aria-label="بحث">
          <Search className="size-5" />
        </Button>
      </form>
      <p className="text-xs text-muted-foreground">{q ? `${rows.length} نتيجة` : 'آخر المسجّلين'}</p>
      {rows.length === 0 ? (
        <p className="rounded-xl border border-dashed bg-card p-6 text-center text-sm text-muted-foreground">لا تلميذ بهذا البحث.</p>
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {rows.map((r) => (
            <li key={r.studentId}>
              <Link href={`/exec/students/${r.userId}`} className="flex items-center gap-3 p-3 active:bg-muted">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{r.fullName ?? '—'}</p>
                  <p className="truncate text-xs text-muted-foreground" dir="ltr">
                    {r.phone ?? r.email}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <UserStatusBadge status={r.status} />
                  <span className="text-[11px] text-muted-foreground">{formatDate(r.createdAt)}</span>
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
