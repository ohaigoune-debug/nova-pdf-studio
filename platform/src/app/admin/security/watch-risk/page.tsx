import Link from 'next/link'
import { Flame, PlayCircle, ScanSearch, ShieldCheck, UserRound } from 'lucide-react'
import { UserStatusButton } from '@/components/domain/user-status-button'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState, PageHeader, StatCard } from '@/components/ui/misc'
import { formatDateTime } from '@/lib/utils'
import { requirePageActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { WATCH_RISK_KINDS, WATCH_RISK_KIND_AR, WATCH_RISK_KIND_HINT, WATCH_RISK_LESSON_LIMITS, WATCH_RISK_WINDOWS, listWatchRisk, type WatchRiskKind } from '@/server/services/watch-risk.service'

export const metadata = { title: 'نشاط مشبوه' }
export const dynamic = 'force-dynamic'

const WINDOW_LABEL: Record<number, string> = { 24: 'آخر 24 ساعة', 48: 'آخر 48 ساعة', 168: 'آخر 7 أيام' }

function duration(seconds: number): string {
  if (seconds < 60) return `${seconds} ث`
  if (seconds < 3600) return `${Math.round(seconds / 60)} د`
  const h = Math.floor(seconds / 3600)
  const m = Math.round((seconds % 3600) / 60)
  return m ? `${h} س ${m} د` : `${h} س`
}

const selectClass = 'h-11 w-full rounded-lg border bg-background px-3 text-sm'
const KIND_BADGE: Record<WatchRiskKind, 'destructive' | 'warning' | 'default' | 'muted'> = { RECORDING: 'destructive', SHARING: 'warning', RUSH: 'default', SKIM: 'muted' }

export default async function WatchRiskPage({ searchParams }: { searchParams: Promise<{ hours?: string; lessons?: string }> }) {
  const actor = await requirePageActor('SUPER_ADMIN')
  const { hours, lessons } = await searchParams
  const r = await listWatchRisk(await getDb(), actor, { windowHours: Number(hours), lessonLimit: Number(lessons) })
  return (
    <>
      <PageHeader
        title="نشاط مشبوه: المشاهدة السريعة"
        description="التلاميذ الذين فتحوا عددًا كبيرًا من دروس الفيديو لأول مرة في مدة قصيرة، مصنّفين بالنوع: الأخطر على التسريب أولًا. هذه قرائن تحتاج نظرك قبل أي إجراء: من يراجع ليلة الامتحان قد يظهر هنا أيضًا."
      />
      <Card className="mb-6">
        <CardContent className="pt-6">
          <form method="get" className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <label className="space-y-1 text-sm font-bold">
              <span>المدة</span>
              <select name="hours" defaultValue={String(r.windowHours)} className={selectClass}>
                {WATCH_RISK_WINDOWS.map((h) => (
                  <option key={h} value={h}>
                    {WINDOW_LABEL[h]}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-sm font-bold">
              <span>الحدّ: دروس جديدة في المدة</span>
              <select name="lessons" defaultValue={String(r.lessonLimit)} className={selectClass}>
                {WATCH_RISK_LESSON_LIMITS.map((n) => (
                  <option key={n} value={n}>
                    {n <= 10 ? `${n} دروس أو أكثر` : `${n} درسًا أو أكثر`}
                  </option>
                ))}
              </select>
            </label>
            <Button type="submit">
              <Flame className="size-4" /> اكشف
            </Button>
          </form>
          <p className="mt-3 text-xs text-muted-foreground">
            «درس جديد» = فيديو لم يفتحه التلميذ قبل هذه المدة. «شوهد طويلًا» = 10 دقائق أو أكثر. مدة المشاهدة في فيديو Bunny هي مدة بقاء صفحة الدرس مفتوحة، لا موضع التشغيل. تنبيه الرئيسية يعمل بالإعداد الافتراضي: 24 ساعة و6 دروس.
          </p>
        </CardContent>
      </Card>

      <div className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard label={WATCH_RISK_KIND_AR.RECORDING} value={r.byKind.RECORDING} icon={Flame} tone={r.byKind.RECORDING ? 'destructive' : 'default'} />
        <StatCard label={WATCH_RISK_KIND_AR.SHARING} value={r.byKind.SHARING} icon={Flame} tone={r.byKind.SHARING ? 'warning' : 'default'} />
        <StatCard label={WATCH_RISK_KIND_AR.RUSH} value={r.byKind.RUSH} icon={Flame} />
        <StatCard label={WATCH_RISK_KIND_AR.SKIM} value={r.byKind.SKIM} icon={Flame} />
      </div>

      {r.rows.length === 0 ? (
        <EmptyState icon={ShieldCheck} title="لا نشاط مشبوه في هذه المدة" description="لم يتجاوز أي تلميذ الحدّ المختار. جرّب مدة أطول أو حدًّا أقل." />
      ) : (
        <div className="space-y-4">
          {r.truncated ? <p className="text-sm text-muted-foreground">تظهر أخطر {r.rows.length} حسابًا فقط. ارفع الحدّ لتضييق القائمة.</p> : null}
          {WATCH_RISK_KINDS.filter((k) => r.rows.some((m) => m.kind === k)).map((k) => (
            <section key={k} className="space-y-3" data-testid={`watch-risk-kind-${k}`}>
              <div>
                <h2 className="flex items-center gap-2 text-lg font-bold">
                  <Badge variant={KIND_BADGE[k]}>{WATCH_RISK_KIND_AR[k]}</Badge>
                  <span className="text-sm font-normal text-muted-foreground">({r.rows.filter((m) => m.kind === k).length})</span>
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">{WATCH_RISK_KIND_HINT[k]}</p>
              </div>
          {r.rows.filter((m) => m.kind === k).map((m) => (
            <Card key={m.userId} data-testid="watch-risk-row" className={m.level === 'HIGH' ? 'border-destructive/40' : undefined}>
              <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <CardTitle className="flex flex-wrap items-center gap-2">
                    <UserRound className="size-5" /> {m.fullName || '—'}
                    <Badge variant={m.level === 'HIGH' ? 'destructive' : 'warning'}>
                      {m.level === 'HIGH' ? 'خطر عالٍ' : 'خطر متوسط'} · {m.score}/100
                    </Badge>
                  </CardTitle>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Badge variant="outline" dir="ltr">
                      {m.code}
                    </Badge>
                    {m.phone ? <span dir="ltr">{m.phone}</span> : null}
                    {m.email ? <span dir="ltr">{m.email}</span> : null}
                    <Badge variant={m.status === 'ACTIVE' ? 'success' : 'muted'}>{m.status === 'ACTIVE' ? 'نشط' : 'موقوف'}</Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    أنشئ الحساب {formatDateTime(m.createdAt)} · النشاط من {formatDateTime(m.firstAt)} إلى {formatDateTime(m.lastAt)}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button asChild size="sm" variant="outline">
                    <Link href={`/admin/security/leaks?q=${m.code}`}>
                      <ScanSearch className="size-4" /> ملفه في كشف التسريب
                    </Link>
                  </Button>
                  <UserStatusButton userId={m.userId} status={m.status} />
                </div>
              </CardHeader>
              <CardContent className="space-y-4 text-sm">
                <ul className="flex flex-wrap gap-2">
                  {m.reasons.map((reason, i) => (
                    <li key={i}>
                      <Badge variant={i === 0 ? 'default' : 'secondary'}>{reason}</Badge>
                    </li>
                  ))}
                </ul>
                <p className="text-muted-foreground">
                  {m.newLessons} درس جديد · {duration(m.seconds)} مشاهدة · {m.longLessons} شوهد طويلًا · {m.skimmed} فُتح أقل من دقيقة · {m.distinctIps} شبكة · {m.devices} جهاز
                  {m.takeovers ? ` · ${m.takeovers} إغلاق لجلسات أخرى` : ''}
                </p>
                <details>
                  <summary className="flex cursor-pointer items-center gap-1.5 font-bold">
                    <PlayCircle className="size-4" /> الدروس التي فتحها ({m.newLessons})
                  </summary>
                  <ul className="mt-2 divide-y rounded-lg border">
                    {m.lessons.map((l, i) => (
                      <li key={i} className="flex flex-wrap justify-between gap-2 p-2.5">
                        <span className="font-medium">{l.title}</span>
                        <span className="text-xs text-muted-foreground">
                          {formatDateTime(l.firstAt)} · {duration(l.seconds)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              </CardContent>
            </Card>
          ))}
            </section>
          ))}
        </div>
      )}
    </>
  )
}
