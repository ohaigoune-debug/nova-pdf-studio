import { ArrowRight, GraduationCap, Headphones, PhoneCall, PhoneIncoming, ShoppingBag, UserCog } from 'lucide-react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import type { ReactNode } from 'react'
import { UserStatusBadge } from '@/components/domain/status-badges'
import { UserStatusButton } from '@/components/domain/user-status-button'
import { Badge } from '@/components/ui/badge'
import { RULE_AR, type CcRule } from '@/lib/call-center'
import { formatDate, formatDateTime } from '@/lib/utils'
import { getCurrentActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import type { OrderStatus, PaymentMethod } from '@/server/db/schema/enums'
import { isAppError } from '@/server/lib/errors'
import { STAFF_ACTION_AR, execStudentFile } from '@/server/services/exec.service'
import { ORDER_STATUS_AR } from '@/server/services/order-status.service'
import { PAYMENT_AR } from '@/server/services/store.service'

export const dynamic = 'force-dynamic'

const OUTCOME_AR: Record<string, string> = { ANSWERED: 'ردّ', NO_ANSWER: 'لم يردّ', BUSY: 'مشغول', REJECTED: 'رفض', FAILED: 'فشل', SENT: 'أُرسلت', SIMULATED: 'محاكاة' }
const ENR_STATUS_AR: Record<string, string> = { ACTIVE: 'مفعّلة', EXPIRED: 'انتهت', REVOKED: 'أُلغيت' }
const SOURCE_AR: Record<string, string> = { BOOK_ORDER: 'طلب كتاب', MANUAL: 'تفعيل يدوي', GIFT: 'هدية', CLAIM: 'مطالبة', CODE: 'كود', ONLINE_PAYMENT: 'دفع إلكتروني', POS: 'نقطة بيع' }
const EVENT_AR: Record<string, string> = { confirmed: 'أكّد', already_confirmed: 'مؤكَّد من قبل', no_order: 'لا طلب', invalid_phone: 'رقم خاطئ', disabled: 'معطّل', phone_verified: 'تحقّق الهاتف' }

function Section({ title, icon: Icon, count, children }: { title: string; icon: typeof PhoneCall; count?: number; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="flex items-center gap-2 font-bold">
        <Icon className="size-5 text-primary" /> {title}
        {count !== undefined ? <span className="text-sm font-normal text-muted-foreground">({count})</span> : null}
      </h2>
      {children}
    </section>
  )
}
const Empty = ({ text }: { text: string }) => <p className="rounded-xl border border-dashed p-4 text-center text-sm text-muted-foreground">{text}</p>

/**
 * ملف التلميذ للمدير التنفيذي: حسابه (وتعطيله/إعادة تفعيله)، دوراته، طلباته بعدد محاولات الاتصال،
 * وكل اتصال به: مكالمات الآلة محاولةً محاولة (ردّ/لم يردّ/ضغط كذا)، وما فعله الموظفون، ومكالماته الواردة برسائلها.
 */
export default async function ExecStudentFilePage({ params }: { params: Promise<{ id: string }> }) {
  const actor = (await getCurrentActor())!
  const { id } = await params
  let f
  try {
    f = await execStudentFile(await getDb(), actor, id)
  } catch (e) {
    if (isAppError(e)) notFound()
    throw e
  }
  const noAnswer = f.machine.filter((m) => m.kind === 'CALL' && m.outcome && m.outcome !== 'ANSWERED').length
  const answered = f.machine.filter((m) => m.kind === 'CALL' && m.outcome === 'ANSWERED').length
  const staffNoAnswer = f.staff.filter((s) => s.status === 'NO_ANSWER').length
  return (
    <div className="space-y-6">
      <Link href="/exec/students" className="inline-flex items-center gap-1 text-sm text-muted-foreground">
        <ArrowRight className="size-4" /> التلاميذ
      </Link>

      <div className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg font-bold">{f.fullName}</h1>
            <p className="truncate text-xs text-muted-foreground" dir="ltr">
              {f.email}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              سجّل {formatDate(f.createdAt)}
              {f.lastLoginAt ? ` · آخر دخول ${formatDateTime(f.lastLoginAt)}` : ' · لم يدخل بعد'}
            </p>
          </div>
          <UserStatusBadge status={f.status} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          {f.phone ? (
            <a href={`tel:${f.phone}`} className="flex h-12 items-center justify-center gap-2 rounded-lg bg-primary font-bold text-primary-foreground" dir="ltr">
              <PhoneCall className="size-4" /> {f.phone}
            </a>
          ) : null}
          {f.guardianPhone ? (
            <a href={`tel:${f.guardianPhone}`} className="flex h-12 flex-col items-center justify-center rounded-lg border font-bold text-primary" dir="ltr">
              <span className="text-[10px] font-normal text-muted-foreground">الولي</span>
              {f.guardianPhone}
            </a>
          ) : null}
        </div>
        <div className="flex items-center justify-between gap-2 border-t pt-3 text-sm">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <UserCog className="size-4" /> {f.status === 'ACTIVE' ? 'الحساب يعمل' : 'الحساب معطَّل: لا يدخل ولا يشاهد'}
          </span>
          <UserStatusButton userId={f.userId} status={f.status} />
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl border bg-card p-2">
          <p className="text-2xl font-bold tabular">{answered}</p>
          <p className="text-[11px] text-muted-foreground">ردّ على الآلة</p>
        </div>
        <div className="rounded-xl border bg-card p-2">
          <p className="text-2xl font-bold tabular text-warning">{noAnswer}</p>
          <p className="text-[11px] text-muted-foreground">لم يردّ على الآلة</p>
        </div>
        <div className="rounded-xl border bg-card p-2">
          <p className="text-2xl font-bold tabular text-warning">{staffNoAnswer}</p>
          <p className="text-[11px] text-muted-foreground">«لا يردّ» عند الموظفين</p>
        </div>
      </div>

      <Section title="دوراته" icon={GraduationCap} count={f.courses.length}>
        {f.courses.length === 0 ? (
          <Empty text="لا دورة مفعّلة. فعّلها يدويًا من «المزيد ← الدورات»." />
        ) : (
          <ul className="divide-y rounded-xl border bg-card text-sm">
            {f.courses.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-2 p-3">
                <span className="font-semibold">{c.title}</span>
                <Badge variant={c.status === 'ACTIVE' ? 'success' : 'muted'}>{ENR_STATUS_AR[c.status] ?? c.status}</Badge>
                <span className="text-xs text-muted-foreground">
                  {SOURCE_AR[c.source] ?? c.source} · {formatDate(c.activatedAt)}
                  {c.expiresAt ? ` ← ${formatDate(c.expiresAt)}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="طلباته" icon={ShoppingBag} count={f.orders.length}>
        {f.orders.length === 0 ? (
          <Empty text="لا طلبات." />
        ) : (
          <ul className="divide-y rounded-xl border bg-card text-sm">
            {f.orders.map((o) => (
              <li key={o.id} className="space-y-1 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/exec/calls?tab=search&q=${encodeURIComponent(o.number)}`} className="font-mono text-xs underline" dir="ltr">
                    {o.number}
                  </Link>
                  <Badge variant={o.status === 'DELIVERED' || o.status === 'CONFIRMED' ? 'success' : o.status === 'CANCELLED' || o.status === 'RETURNED' ? 'destructive' : 'warning'}>{ORDER_STATUS_AR[o.status as OrderStatus] ?? o.status}</Badge>
                  <span className="text-xs text-muted-foreground">{PAYMENT_AR[o.paymentMethod as PaymentMethod] ?? o.paymentMethod}</span>
                  <span className="text-xs tabular">{o.totalDzd} دج</span>
                </div>
                <p className="text-xs text-muted-foreground">{o.itemsText || '—'}</p>
                <p className="text-xs text-muted-foreground">
                  {formatDateTime(o.createdAt)} · محاولات اتصال: {o.confirmAttempts}
                  {o.lastCallAt ? ` · آخرها ${formatDateTime(o.lastCallAt)}` : ''}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="ما فعله الموظفون" icon={UserCog} count={f.staff.length}>
        {f.staff.length === 0 ? (
          <Empty text="لم يتدخّل موظف بعد." />
        ) : (
          <ul className="divide-y rounded-xl border bg-card text-sm">
            {f.staff.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-2 p-2.5">
                <span className="font-semibold">{s.who}</span>
                <span className="text-muted-foreground">{STAFF_ACTION_AR[s.action] ?? s.action}</span>
                {s.status ? <Badge variant={s.status === 'NO_ANSWER' || s.status === 'CALL_LATER' ? 'warning' : s.status === 'CANCELLED' ? 'destructive' : 'success'}>{ORDER_STATUS_AR[s.status as OrderStatus] ?? s.status}</Badge> : null}
                {s.reason ? <span className="text-xs text-muted-foreground">— {s.reason}</span> : null}
                <span className="ms-auto text-xs text-muted-foreground">{formatDateTime(s.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="مكالمات الآلة ورسائلها" icon={Headphones} count={f.machine.length}>
        {f.machine.length === 0 ? (
          <Empty text="لم تتصل به الآلة بعد." />
        ) : (
          <ul className="divide-y rounded-xl border bg-card text-sm">
            {f.machine.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-2 p-2.5">
                <Badge variant={m.kind === 'CALL' ? 'default' : 'secondary'}>{m.kind === 'CALL' ? 'مكالمة' : 'رسالة'}</Badge>
                <span className="text-xs">{RULE_AR[m.rule as CcRule] ?? m.rule}</span>
                {m.outcome ? (
                  <Badge variant={m.outcome === 'ANSWERED' || m.outcome === 'SENT' ? 'success' : 'warning'}>
                    {OUTCOME_AR[m.outcome] ?? m.outcome}
                    {m.digit ? ` · ضغط ${m.digit}` : ''}
                  </Badge>
                ) : (
                  <Badge variant="muted">جارية</Badge>
                )}
                <span className="font-mono text-[11px] text-muted-foreground" dir="ltr">
                  {m.phone}
                </span>
                {m.simSlot ? <span className="text-[11px] text-muted-foreground">شريحة {m.simSlot}</span> : null}
                <span className="ms-auto text-xs text-muted-foreground">{formatDateTime(m.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="اتصل هو بنا" icon={PhoneIncoming} count={f.inbound.length}>
        {f.inbound.length === 0 ? (
          <Empty text="لم يتصل بالرقم الرسمي." />
        ) : (
          <ul className="space-y-2">
            {f.inbound.map((c) => (
              <li key={c.id} className="space-y-2 rounded-xl border bg-card p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={c.status === 'NEW' ? 'warning' : 'success'}>{c.status === 'NEW' ? 'جديدة' : 'عولجت'}</Badge>
                  {c.choice ? <span className="text-xs">اختار {c.choice}</span> : null}
                  <span className="ms-auto text-xs text-muted-foreground">{formatDateTime(c.at)}</span>
                </div>
                {c.hasRecording ? <audio controls preload="none" src={`/api/v1/callcenter/recordings/${c.id}`} className="w-full" /> : null}
                {c.handledNote ? <p className="text-xs text-muted-foreground">ملاحظة: {c.handledNote}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </Section>

      {f.manual.length ? (
        <Section title="سجلّ المكالمات القديم" icon={PhoneCall} count={f.manual.length}>
          <ul className="divide-y rounded-xl border bg-card text-sm">
            {f.manual.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-2 p-2.5">
                <Badge variant="secondary">{m.channel === 'sms' ? 'رسالة' : 'مكالمة'}</Badge>
                <span>{EVENT_AR[m.result] ?? m.result}</span>
                {m.orderNumber ? (
                  <span className="font-mono text-[11px] text-muted-foreground" dir="ltr">
                    {m.orderNumber}
                  </span>
                ) : null}
                <span className="ms-auto text-xs text-muted-foreground">{formatDateTime(m.at)}</span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  )
}
