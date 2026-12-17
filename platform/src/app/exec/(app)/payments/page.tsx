import { CreditCard, Search } from 'lucide-react'
import Link from 'next/link'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn, formatDateTime } from '@/lib/utils'
import { getCurrentActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import type { OrderStatus } from '@/server/db/schema/enums'
import { EXEC_PAYMENT_STATUSES, PAYMENT_STATUS_AR, listOnlinePayments } from '@/server/services/exec.service'
import { ORDER_STATUS_AR } from '@/server/services/order-status.service'

export const dynamic = 'force-dynamic'

const VARIANT: Record<string, 'success' | 'destructive' | 'warning' | 'muted'> = { PAID: 'success', FAILED: 'destructive', EXPIRED: 'muted', PENDING: 'warning', MISMATCH: 'destructive' }

/**
 * «الدفع الإلكتروني»: عملية عملية (بطاقة CIB/الذهبية عبر Guiddini/SATIM) — حالتها عند البوابة، مبلغها، طلبها وصاحبها.
 * قرار المالك (17 ديسمبر 2026): مبلغ كل عملية وحدها، ولا مجموع ولا مداخيل في أي مكان من هذه الصفحة.
 */
export default async function ExecPaymentsPage({ searchParams }: { searchParams: Promise<{ status?: string; q?: string }> }) {
  const actor = (await getCurrentActor())!
  const sp = await searchParams
  const status = (EXEC_PAYMENT_STATUSES as readonly string[]).includes(sp.status ?? '') ? sp.status! : null
  const q = (sp.q ?? '').trim().slice(0, 60)
  const rows = await listOnlinePayments(await getDb(), actor, { status, q })
  const href = (s: string | null) => {
    const p = new URLSearchParams()
    if (s) p.set('status', s)
    if (q) p.set('q', q)
    const x = p.toString()
    return `/exec/payments${x ? `?${x}` : ''}`
  }
  return (
    <div className="space-y-4">
      <h1 className="flex items-center gap-2 text-lg font-bold">
        <CreditCard className="size-5 text-primary" /> الدفع الإلكتروني
      </h1>
      <div className="flex flex-wrap gap-1.5 text-xs font-semibold">
        {[null, ...EXEC_PAYMENT_STATUSES].map((s) => (
          <Link key={s ?? 'all'} href={href(s)} className={cn('rounded-full border px-3 py-1.5', status === s ? 'border-primary bg-primary text-primary-foreground' : 'bg-card text-muted-foreground')}>
            {s ? PAYMENT_STATUS_AR[s] : 'الكل'}
          </Link>
        ))}
      </div>
      <form className="flex gap-2" action="/exec/payments">
        {status ? <input type="hidden" name="status" value={status} /> : null}
        <Input name="q" defaultValue={q} type="search" placeholder="الهاتف أو رقم الطلب أو مرجع البوابة" className="h-11" />
        <Button type="submit" variant="secondary" className="h-11 shrink-0" aria-label="بحث">
          <Search className="size-4" />
        </Button>
      </form>
      {rows.length === 0 ? (
        <p className="rounded-xl border border-dashed bg-card p-6 text-center text-sm text-muted-foreground">لا عمليات بهذا البحث.</p>
      ) : (
        <ul className="divide-y rounded-xl border bg-card text-sm">
          {rows.map((r) => (
            <li key={r.id} className="space-y-1 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={VARIANT[r.status] ?? 'muted'}>{PAYMENT_STATUS_AR[r.status] ?? r.status}</Badge>
                <span className="font-bold tabular">{r.amountDzd} دج</span>
                <Link href={`/exec/students/${r.userId}`} className="font-semibold underline-offset-2 hover:underline">
                  {r.customerName}
                </Link>
                <a href={`tel:${r.phone}`} className="font-mono text-xs text-primary" dir="ltr">
                  {r.phone}
                </a>
              </div>
              <p className="text-xs text-muted-foreground">
                <Link href={`/exec/calls?tab=search&q=${encodeURIComponent(r.orderNumber)}`} className="font-mono underline" dir="ltr">
                  {r.orderNumber}
                </Link>{' '}
                · الطلب: {ORDER_STATUS_AR[r.orderStatus as OrderStatus] ?? r.orderStatus}
                {r.gatewayRef ? (
                  <>
                    {' '}
                    · مرجع البوابة <span dir="ltr">{r.gatewayRef}</span>
                  </>
                ) : null}
              </p>
              <p className="text-xs text-muted-foreground">
                بدأت {formatDateTime(r.createdAt)}
                {r.paidAt ? ` · دُفعت ${formatDateTime(r.paidAt)}` : ''}
                {r.gatewayStatus && r.status !== 'PAID' ? ` · ردّ البوابة: ${r.gatewayStatus}` : ''}
              </p>
            </li>
          ))}
        </ul>
      )}
      <p className="text-center text-[11px] text-muted-foreground">آخر 150 عملية. بطاقة خُصمت ورُفضت العملية؟ الشكوى تمرّ عبر ساتيم.</p>
    </div>
  )
}
