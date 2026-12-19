import Link from 'next/link'
import { MessageSquareDot, PhoneCall, ShieldCheck } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState, PageHeader, StatCard } from '@/components/ui/misc'
import { formatDateTime } from '@/lib/utils'
import { requirePageActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { OTP_HEALTH_WINDOWS, OTP_OPERATOR_AR, OTP_PURPOSE_AR, OTP_STUCK_AFTER_MINUTES, otpHealth, timesLabel, type OtpHealthBucket } from '@/server/services/otp-health.service'

export const metadata = { title: 'صحة رمز التحقق' }
export const dynamic = 'force-dynamic'

const WINDOW_LABEL: Record<number, string> = { 24: 'آخر 24 ساعة', 168: 'آخر 7 أيام' }
const rate = (b: OtpHealthBucket) => (b.rate === null ? '—' : `${b.rate}%`)
/** أقل من 70% نجاح مع عشر محاولات فأكثر = يستحق مراسلة المزوّد */
const weak = (b: OtpHealthBucket) => b.rate !== null && b.sessions >= 10 && b.rate < 70
/** أقل من عشر محاولات: العدد صغير للحكم، فتظهر النسبة بلون محايد */
const tone = (b: OtpHealthBucket): 'destructive' | 'muted' | 'success' => (weak(b) ? 'destructive' : b.sessions < 10 ? 'muted' : 'success')

export default async function OtpHealthPage({ searchParams }: { searchParams: Promise<{ hours?: string }> }) {
  const actor = await requirePageActor('SUPER_ADMIN')
  const h = await otpHealth(await getDb(), actor, { windowHours: Number((await searchParams).hours) })
  return (
    <>
      <PageHeader
        title="صحة رمز التحقق"
        description="كم محاولة طلبت الرمز وكم نجحت، حسب المتعامل والغرض، ومن طلب الرمز ولم ينجح. المنصة تعرف أن المزوّد قبِل الرسالة، لا أنها وصلت إلى الهاتف: فالنسبة هنا هي من أدخل الرمز الصحيح فعلًا."
      />
      <div className="mb-4 flex flex-wrap gap-2">
        {OTP_HEALTH_WINDOWS.map((w) => (
          <Link key={w} href={`/admin/security/otp-health?hours=${w}`} className={`rounded-lg border px-4 py-2 text-sm font-semibold ${h.windowHours === w ? 'border-primary bg-primary/10 text-primary' : 'bg-card text-muted-foreground'}`}>
            {WINDOW_LABEL[w]}
          </Link>
        ))}
      </div>
      <div className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard label="محاولات (هاتف + غرض)" value={h.total.sessions} icon={MessageSquareDot} />
        <StatCard label="نسبة النجاح" value={rate(h.total)} hint={`${h.total.verified} نجحت`} icon={ShieldCheck} tone={weak(h.total) ? 'destructive' : h.total.sessions < 10 ? 'default' : 'success'} />
        <StatCard label="رفضها المزوّد عند الإرسال" value={h.sendFailures} hint={`من ${h.codes} رمز`} icon={MessageSquareDot} tone={h.sendFailures ? 'destructive' : 'default'} />
        <StatCard label="أعاد الطلب وأدخل رمزًا خاطئًا" value={h.retriedWithWrongCode} hint="قد يكون الرمز الأول وصل متأخرًا" icon={MessageSquareDot} tone={h.retriedWithWrongCode ? 'warning' : 'default'} />
      </div>

      <div className="mb-6 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>حسب المتعامل</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y text-sm">
              {h.byOperator.map((o) => (
                <li key={o.operator} className="flex items-center justify-between gap-3 py-2.5" data-testid="otp-operator">
                  <span className="font-semibold">{OTP_OPERATOR_AR[o.operator]}</span>
                  <span className="flex items-center gap-2">
                    <span className="text-muted-foreground">
                      {o.verified} من {o.sessions}
                    </span>
                    <Badge variant={tone(o)}>{rate(o)}</Badge>
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-muted-foreground">المتعامل يُعرف من بادئة الرقم. متعامل نسبته أضعف بوضوح من غيره يستحق مراسلة مزوّد الرسائل بشأنه.</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>حسب الغرض</CardTitle>
          </CardHeader>
          <CardContent>
            {h.byPurpose.length === 0 ? (
              <p className="text-sm text-muted-foreground">لا رموز في هذه المدة.</p>
            ) : (
              <ul className="divide-y text-sm">
                {h.byPurpose.map((p) => (
                  <li key={p.purpose} className="flex items-center justify-between gap-3 py-2.5">
                    <span className="font-semibold">{OTP_PURPOSE_AR[p.purpose]}</span>
                    <span className="flex items-center gap-2">
                      <span className="text-muted-foreground">
                        {p.verified} من {p.sessions}
                      </span>
                      <Badge variant={tone(p)}>{rate(p)}</Badge>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>طلبوا الرمز ولم ينجحوا ({h.stuckTotal})</CardTitle>
        </CardHeader>
        <CardContent>
          {h.stuck.length === 0 ? (
            <EmptyState icon={ShieldCheck} title="لا أحد عالق" description={`كل من طلب الرمز نجح، أو لم تمرّ ${OTP_STUCK_AFTER_MINUTES} دقائق على آخر طلب.`} />
          ) : (
            <ul className="divide-y text-sm">
              {h.stuck.map((s) => (
                <li key={`${s.purpose}:${s.phone}`} className="flex flex-wrap items-center justify-between gap-3 py-3" data-testid="otp-stuck">
                  <div className="min-w-0 space-y-1">
                    <p className="font-semibold">
                      {s.fullName || '—'} <span dir="ltr">{s.phone}</span>
                    </p>
                    <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <Badge variant="outline">{OTP_PURPOSE_AR[s.purpose]}</Badge>
                      <span>{OTP_OPERATOR_AR[s.operator]}</span>
                      <span>طلب {timesLabel(s.requests)}</span>
                      {s.wrongAttempts ? <span>أدخل رمزًا خاطئًا {timesLabel(s.wrongAttempts)}</span> : <span>لم يُدخل أي رمز</span>}
                      {s.sendFailed ? <Badge variant="destructive">رفض المزوّد الإرسال</Badge> : null}
                      <span>{formatDateTime(s.lastAt)}</span>
                    </p>
                  </div>
                  <a href={`tel:${s.phone}`} className="flex min-h-10 items-center gap-1.5 rounded-lg border px-3 font-semibold hover:border-primary/50">
                    <PhoneCall className="size-4" /> اتصل
                  </a>
                </li>
              ))}
            </ul>
          )}
          {h.stuckTotal > h.stuck.length ? <p className="mt-3 text-xs text-muted-foreground">يظهر أحدث {h.stuck.length} فقط.</p> : null}
          {h.truncated ? <p className="mt-3 text-xs text-muted-foreground">الرموز كثيرة جدًّا في هذه المدة: حُسب أحدثها فقط.</p> : null}
        </CardContent>
      </Card>
    </>
  )
}
