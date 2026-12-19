import { MessageSquareDot, PhoneCall, ShieldCheck } from 'lucide-react'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Badge } from '@/components/ui/badge'
import { formatDateTime } from '@/lib/utils'
import { getCurrentActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { OTP_OPERATOR_AR, OTP_PURPOSE_AR, otpHealth, timesLabel } from '@/server/services/otp-health.service'

export const dynamic = 'force-dynamic'

/**
 * «رمز التحقق: من لم ينجح» للمدير التنفيذي (19 ديسمبر 2026): من طلب الرمز ولم يتحقق، ليتصل به ويساعده.
 * الضغط على الاسم يفتح ملف التلميذ إن كان له حساب؛ زر «اتصل» يفتح الاتصال مباشرة.
 */
export default async function ExecOtpPage({ searchParams }: { searchParams: Promise<{ hours?: string }> }) {
  // الصفحة تُرسم مع القالب في آن واحد: بلا جلسة نحوّل هنا أيضًا بدل خطأ في الخدمة
  const actor = await getCurrentActor()
  if (!actor) redirect('/exec/login')
  const h = await otpHealth(await getDb(), actor, { windowHours: Number((await searchParams).hours) })
  return (
    <div className="space-y-4">
      <div>
        <h1 className="flex items-center gap-2 text-lg font-bold">
          <MessageSquareDot className="size-5 text-primary" /> رمز التحقق: من لم ينجح
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          نجح {h.total.verified} من {h.total.sessions} {h.total.rate === null ? '' : `(${h.total.rate}%)`} في {h.windowHours === 24 ? 'آخر 24 ساعة' : 'آخر 7 أيام'}.
        </p>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {[
          { hours: 24, label: '24 ساعة' },
          { hours: 168, label: '7 أيام' }
        ].map((w) => (
          <Link key={w.hours} href={`/exec/otp?hours=${w.hours}`} className={`flex min-h-11 items-center justify-center rounded-lg border text-sm font-semibold ${h.windowHours === w.hours ? 'border-primary bg-primary/10 text-primary' : 'bg-card text-muted-foreground'}`}>
            {w.label}
          </Link>
        ))}
      </div>
      {h.stuck.length === 0 ? (
        <p className="flex flex-col items-center gap-2 rounded-xl border border-dashed bg-card p-6 text-center text-sm text-muted-foreground">
          <ShieldCheck className="size-6" /> لا أحد عالق الآن.
        </p>
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {h.stuck.map((s) => (
            <li key={`${s.purpose}:${s.phone}`} className="flex items-center gap-3 p-3" data-testid="exec-otp-stuck">
              <div className="min-w-0 flex-1 space-y-1">
                {s.userId ? (
                  <Link href={`/exec/students/${s.userId}`} className="block truncate font-semibold underline-offset-2 hover:underline">
                    {s.fullName || 'ملف التلميذ'}
                  </Link>
                ) : (
                  <p className="truncate font-semibold">بلا حساب بعد</p>
                )}
                <p className="text-sm" dir="ltr">
                  {s.phone}
                </p>
                <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <Badge variant="outline">{OTP_PURPOSE_AR[s.purpose]}</Badge>
                  <span>{OTP_OPERATOR_AR[s.operator]}</span>
                  <span>طلب {timesLabel(s.requests)}</span>
                  {s.sendFailed ? <Badge variant="destructive">لم تُرسل</Badge> : s.wrongAttempts ? <span>رمز خاطئ {timesLabel(s.wrongAttempts)}</span> : <span>لم يُدخل الرمز</span>}
                </p>
                <p className="text-xs text-muted-foreground">{formatDateTime(s.lastAt)}</p>
              </div>
              <a href={`tel:${s.phone}`} className="flex min-h-12 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-4 font-semibold text-primary-foreground" aria-label={`اتصل بـ ${s.phone}`}>
                <PhoneCall className="size-4" /> اتصل
              </a>
            </li>
          ))}
        </ul>
      )}
      {h.stuckTotal > h.stuck.length ? <p className="text-xs text-muted-foreground">يظهر أحدث {h.stuck.length} من {h.stuckTotal}.</p> : null}
    </div>
  )
}
