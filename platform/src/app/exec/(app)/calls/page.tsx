import { PhoneCall, PhoneIncoming, Search, UserRoundCheck } from 'lucide-react'
import Link from 'next/link'
import { HumanTaskActions, InboundActions } from '@/components/call-center/call-center-forms'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { EmptyState } from '@/components/ui/misc'
import { WorkerDeck } from '@/components/worker/worker-deck'
import { WorkerOrderCard } from '@/components/worker/worker-orders'
import { RULE_AR, type CcRule } from '@/lib/call-center'
import { cn, formatDateTime } from '@/lib/utils'
import { getCurrentActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { getCallCenterConfig, listHumanQueue, listInbound, listRecentTasks } from '@/server/services/call-center.service'
import { ecotrackOperatorStatus } from '@/server/services/ecotrack.service'
import { listStreams, listWilayas } from '@/server/services/reference.service'
import { listConfirmationQueue, searchOrdersForWorker } from '@/server/services/store.service'
import { toWorkerOrder } from '@/app/worker/(app)/worker-order'

export const dynamic = 'force-dynamic'

const TARGET_AR: Record<string, string> = { GUARDIAN: 'الولي', STUDENT: 'التلميذ', ORDER: 'هاتف الطلب', CALLER: 'المتصل' }
const STATUS_AR: Record<string, string> = { QUEUED: 'في الطابور', DISPATCHED: 'عند الصندوق', DONE: 'انتهت', FAILED: 'لم تنجح', CANCELLED: 'أُلغيت' }
const OUTCOME_AR: Record<string, string> = { ANSWERED: 'ردّ', NO_ANSWER: 'لم يردّ', BUSY: 'مشغول', REJECTED: 'رفض', FAILED: 'فشل', SENT: 'أُرسلت', SIMULATED: 'محاكاة' }

const TABS = [
  { key: 'queue', label: 'الطابور' },
  { key: 'search', label: 'بحث وتفعيل' },
  { key: 'center', label: 'مركز الاتصال' }
] as const
type Tab = (typeof TABS)[number]['key']

/** رابط ملف صاحب الرقم */
const fileHref = (phone: string) => `/exec/students/phone/${encodeURIComponent(phone)}`

/**
 * «الاتصال»: الطابور كاملًا بطريقة بطاقات تطبيق التأكيد («اتصل» يطلب الرقم من هاتفه — الهاتف الخامس)،
 * والبحث والتفعيل، ومركز الاتصال الآلي: ما ينتظر موظفًا، والمكالمات الواردة برسائلها الصوتية، وآخر ما فعلته الآلة.
 */
export default async function ExecCallsPage({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string }> }) {
  const actor = (await getCurrentActor())!
  const sp = await searchParams
  const tab: Tab = TABS.some((t) => t.key === sp.tab) ? (sp.tab as Tab) : 'queue'
  const db = await getDb()

  const nav = (
    <div className="mb-4 grid grid-cols-3 gap-1 rounded-xl border bg-card p-1 text-sm font-semibold">
      {TABS.map((t) => (
        <Link key={t.key} href={t.key === 'queue' ? '/exec/calls' : `/exec/calls?tab=${t.key}`} className={cn('rounded-lg py-2 text-center', tab === t.key ? 'bg-primary text-primary-foreground' : 'text-muted-foreground')}>
          {t.label}
        </Link>
      ))}
    </div>
  )

  if (tab === 'queue') {
    const [rows, streamRows, wilayaRows] = await Promise.all([listConfirmationQueue(db, actor), listStreams(db), listWilayas(db)])
    return (
      <>
        {nav}
        <WorkerDeck orders={rows.map((r) => toWorkerOrder(r, actor))} claim={null} userId={actor.userId} streams={streamRows.map((r) => ({ id: r.id, name: r.nameAr }))} wilayas={wilayaRows.map((w) => ({ id: w.id, name: `${w.code} — ${w.nameAr}` }))} />
      </>
    )
  }

  if (tab === 'search') {
    const q = (sp.q ?? '').slice(0, 40)
    const [rows, eco] = await Promise.all([searchOrdersForWorker(db, actor, q), ecotrackOperatorStatus(db, actor)])
    return (
      <div className="space-y-4">
        {nav}
        <form className="flex gap-2" action="/exec/calls">
          <input type="hidden" name="tab" value="search" />
          <Input name="q" defaultValue={q} type="search" inputMode="tel" dir="ltr" placeholder="رقم الهاتف أو رقم الطلب" className="h-12 text-lg" autoFocus={!q} />
          <Button type="submit" className="h-12 shrink-0" aria-label="بحث">
            <Search className="size-5" />
          </Button>
        </form>
        {!q ? (
          <p className="rounded-xl border border-dashed bg-card p-6 text-center text-sm text-muted-foreground">اكتب رقم هاتف الزبون (10 أرقام) أو جزءًا من رقم الطلب.</p>
        ) : rows.length === 0 ? (
          <p className="rounded-xl border border-dashed bg-card p-6 text-center text-sm text-muted-foreground">لا طلبات بهذا الرقم.</p>
        ) : (
          <ul className="space-y-3">
            {rows.map((r) => (
              <WorkerOrderCard key={r.id} order={toWorkerOrder(r, actor)} ecotrack={eco.enabled} />
            ))}
          </ul>
        )}
      </div>
    )
  }

  const [human, inbound, recent, cfg] = await Promise.all([listHumanQueue(db, actor), listInbound(db, actor, 'NEW'), listRecentTasks(db, actor, 40), getCallCenterConfig(db)])
  return (
    <div className="space-y-5">
      {nav}
      <section className="space-y-2">
        <h2 className="flex items-center gap-2 font-bold">
          <UserRoundCheck className="size-5 text-primary" /> ينتظر موظفًا ({human.length})
        </h2>
        {human.length === 0 ? (
          <EmptyState icon={UserRoundCheck} title="لا شيء ينتظر" description="كل ما وصل عالجته الآلة أو عالجه الموظفون." />
        ) : (
          <ul className="space-y-2">
            {human.map((h) => (
              <li key={h.id} className="space-y-2 rounded-xl border bg-card p-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Badge variant="warning">{RULE_AR[h.rule as CcRule] ?? h.rule}</Badge>
                  <Link href={fileHref(h.phone)} className="font-semibold underline-offset-2 hover:underline">
                    {h.customerName ?? 'ملف الرقم'}
                  </Link>
                  <span className="text-xs text-muted-foreground">({TARGET_AR[h.target] ?? h.target})</span>
                  {h.orderNumber ? (
                    <span className="font-mono text-[11px] text-muted-foreground" dir="ltr">
                      {h.orderNumber}
                    </span>
                  ) : null}
                </div>
                <p className="text-sm font-semibold">{h.humanReason}</p>
                {h.context ? <p className="text-xs text-muted-foreground">السبب: {h.context}</p> : null}
                <a href={`tel:${h.phone}`} className="flex h-12 items-center justify-center gap-2 rounded-lg bg-primary text-base font-bold text-primary-foreground" dir="ltr">
                  <PhoneCall className="size-5" /> {h.phone}
                </a>
                <HumanTaskActions id={h.id} canRetry={h.kind === 'CALL'} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="flex items-center gap-2 font-bold">
          <PhoneIncoming className="size-5 text-primary" /> المكالمات الواردة ({inbound.length})
        </h2>
        {inbound.length === 0 ? (
          <EmptyState icon={PhoneIncoming} title="لا مكالمات واردة جديدة" description="حين يتصل تلميذ أو وليّ بالرقم الرسمي تظهر مكالمته ورسالته هنا." />
        ) : (
          <ul className="space-y-2">
            {inbound.map((c) => (
              <li key={c.id} className="space-y-2 rounded-xl border bg-card p-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Badge variant="secondary">{c.choice ? `${c.choice} · ${cfg.inboundMenu[c.choice] ?? 'خيار'}` : 'بلا اختيار'}</Badge>
                  <Link href={fileHref(c.phone)} className="font-semibold underline-offset-2 hover:underline">
                    {c.customerName ?? 'رقم غير معروف'}
                  </Link>
                  <span className="text-xs text-muted-foreground">{formatDateTime(c.createdAt)}</span>
                </div>
                {c.hasRecording ? <audio controls preload="none" src={`/api/v1/callcenter/recordings/${c.id}`} className="w-full" /> : <p className="text-xs text-muted-foreground">لم يترك رسالة صوتية.</p>}
                <a href={`tel:${c.phone}`} className="flex h-11 items-center justify-center gap-2 rounded-lg border text-base font-bold text-primary" dir="ltr">
                  <PhoneCall className="size-5" /> {c.phone}
                </a>
                <InboundActions id={c.id} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="font-bold">آخر ما فعلته الآلة</h2>
        {recent.length === 0 ? (
          <EmptyState icon={PhoneCall} title="لا شيء بعد" />
        ) : (
          <ul className="divide-y rounded-xl border bg-card text-sm">
            {recent.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-2 p-2.5">
                <Badge variant={t.kind === 'CALL' ? 'default' : 'secondary'}>{RULE_AR[t.rule as CcRule] ?? t.rule}</Badge>
                <Link href={fileHref(t.phone)} className="font-mono text-xs underline-offset-2 hover:underline" dir="ltr">
                  {t.phone}
                </Link>
                <Badge variant={t.status === 'DONE' ? 'success' : t.status === 'FAILED' ? 'destructive' : 'muted'}>{STATUS_AR[t.status] ?? t.status}</Badge>
                {t.outcome ? (
                  <span className="text-xs">
                    {OUTCOME_AR[t.outcome] ?? t.outcome}
                    {t.digit ? ` · ضغط ${t.digit}` : ''}
                  </span>
                ) : null}
                {t.simulated ? <Badge variant="warning">محاكاة</Badge> : null}
                <span className="text-xs text-muted-foreground">
                  {t.attempts ? `محاولة ${t.attempts} · ` : ''}
                  {formatDateTime(t.status === 'QUEUED' ? t.runAfter : t.updatedAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
