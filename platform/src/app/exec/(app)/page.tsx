import { CreditCard, Headphones, ListChecks, MessageSquareWarning, PhoneIncoming, PhoneForwarded, Shuffle, ShoppingBag, UserPlus, Users } from 'lucide-react'
import Link from 'next/link'
import type { LucideIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { cn, formatDateTime } from '@/lib/utils'
import { getCurrentActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { callCenterOverview } from '@/server/services/call-center.service'
import { execOverview } from '@/server/services/exec.service'

export const dynamic = 'force-dynamic'

const MODE_AR = { off: 'متوقف', test: 'تجربة', live: 'تشغيل حقيقي' } as const

function Tile({ href, label, value, icon: Icon, hint, warn }: { href: string; label: string; value: number; icon: LucideIcon; hint?: string; warn?: boolean }) {
  return (
    <Link href={href} className={cn('flex min-h-24 flex-col justify-between rounded-xl border bg-card p-3 active:scale-[0.99]', warn && value > 0 ? 'border-warning/50 bg-warning/10' : '')}>
      <span className="flex items-center gap-1.5 text-sm font-semibold text-muted-foreground">
        <Icon className="size-4 shrink-0" /> {label}
      </span>
      <span className="text-3xl font-bold tabular">{value}</span>
      {hint ? <span className="text-[11px] text-muted-foreground">{hint}</span> : null}
    </Link>
  )
}

/**
 * الرئيسية: أعداد فقط، كل مربّع يفتح بابه. لا دينار واحد هنا (قرار المالك: المدير يرى كل شيء ما عدا المداخيل).
 */
export default async function ExecHomePage() {
  const actor = (await getCurrentActor())!
  const db = await getDb()
  const [o, cc] = await Promise.all([execOverview(db, actor), callCenterOverview(db, actor)])
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge variant={cc.mode === 'live' ? 'success' : cc.mode === 'test' ? 'warning' : 'muted'}>مركز الاتصال: {MODE_AR[cc.mode]}</Badge>
        <Badge variant={cc.agentOnline ? 'success' : 'destructive'}>
          <Headphones className="me-1 size-3.5" />
          {cc.agentOnline ? 'الصندوق متصل' : cc.agentLastSeenAt ? `الصندوق غير متصل منذ ${formatDateTime(cc.agentLastSeenAt)}` : 'الصندوق لم يتصل بعد'}
        </Badge>
        <Badge variant="secondary">
          اليوم: {cc.today.calls} مكالمة آلية · ردّ {cc.today.answered} · {cc.today.sms} رسالة
        </Badge>
      </div>

      <section className="space-y-2">
        <h2 className="text-sm font-bold text-muted-foreground">يحتاجك الآن</h2>
        <div className="grid grid-cols-2 gap-2.5">
          <Tile href="/exec/calls" label="طابور التأكيد" value={o.queue} icon={ListChecks} hint={o.callLater ? `منها ${o.callLater} «اتصل لاحقًا»` : undefined} warn />
          <Tile href="/exec/calls?tab=center" label="مكالمات واردة" value={o.inboundNew} icon={PhoneIncoming} warn />
          <Tile href="/exec/calls?tab=center" label="تنتظر موظفًا" value={o.needsHuman} icon={PhoneForwarded} hint="لم يردّ بعد كل المحاولات، أو اختيار يُنفَّذ" warn />
          <Tile href="/exec/support" label="شكاوى مفتوحة" value={o.ticketsOpen} icon={MessageSquareWarning} warn />
          <Tile href="/exec/scope" label="تغيير الشعبة" value={o.scopePending} icon={Shuffle} warn />
          <Tile href="/exec/payments?status=MISMATCH" label="دفع للمراجعة" value={o.payments.mismatch} icon={CreditCard} hint="مبلغ مختلف عند البوابة" warn />
        </div>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-bold text-muted-foreground">اليوم</h2>
        <div className="grid grid-cols-2 gap-2.5">
          <Tile href="/exec/students" label="تلاميذ جدد" value={o.studentsToday} icon={UserPlus} hint={`كل التلاميذ: ${o.studentsTotal}`} />
          <Tile href="/exec/calls?tab=search" label="طلبات جديدة" value={o.ordersToday} icon={ShoppingBag} />
          <Tile href="/exec/payments?status=PAID" label="دفع إلكتروني ناجح" value={o.payments.paidToday} icon={CreditCard} hint="عدد العمليات" />
          <Tile href="/exec/payments?status=FAILED" label="دفع فشل" value={o.payments.failedToday} icon={CreditCard} hint={o.payments.pending ? `معلّقة الآن: ${o.payments.pending}` : undefined} />
        </div>
      </section>

      <Link href="/exec/students" className="flex items-center justify-center gap-2 rounded-xl border border-dashed p-3 text-sm font-semibold text-muted-foreground">
        <Users className="size-4" /> ابحث عن تلميذ برقمه أو اسمه
      </Link>
    </div>
  )
}
