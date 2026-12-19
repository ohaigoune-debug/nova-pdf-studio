import { ChevronLeft, Flame, ShieldCheck } from 'lucide-react'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Badge } from '@/components/ui/badge'
import { formatDateTime } from '@/lib/utils'
import { getCurrentActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { WATCH_RISK_KINDS, WATCH_RISK_KIND_AR, WATCH_RISK_KIND_HINT, listWatchRisk, type WatchRiskKind } from '@/server/services/watch-risk.service'

export const dynamic = 'force-dynamic'

const KIND_BADGE: Record<WatchRiskKind, 'destructive' | 'warning' | 'default' | 'muted'> = { RECORDING: 'destructive', SHARING: 'warning', RUSH: 'default', SKIM: 'muted' }
const WINDOWS = [
  { hours: 24, label: '24 ساعة' },
  { hours: 48, label: '48 ساعة' },
  { hours: 168, label: '7 أيام' }
]

function duration(seconds: number): string {
  if (seconds < 60) return `${seconds} ث`
  if (seconds < 3600) return `${Math.round(seconds / 60)} د`
  const h = Math.floor(seconds / 3600)
  const m = Math.round((seconds % 3600) / 60)
  return m ? `${h} س ${m} د` : `${h} س`
}

/**
 * «نشاط مشبوه» للمدير التنفيذي (19 ديسمبر 2026): من يشاهد الدروس بسرعة غير عادية، مصنّفًا بالنوع.
 * الضغط على التلميذ يفتح ملفه (الاتصال به، وتعطيل حسابه إن لزم). الحاجز الحقيقي في الخدمة.
 */
export default async function ExecWatchRiskPage({ searchParams }: { searchParams: Promise<{ hours?: string }> }) {
  // الصفحة تُرسم مع القالب في آن واحد: بلا جلسة نحوّل هنا أيضًا بدل خطأ في الخدمة
  const actor = await getCurrentActor()
  if (!actor) redirect('/exec/login')
  const r = await listWatchRisk(await getDb(), actor, { windowHours: Number((await searchParams).hours) })
  return (
    <div className="space-y-4">
      <div>
        <h1 className="flex items-center gap-2 text-lg font-bold">
          <Flame className="size-5 text-primary" /> نشاط مشبوه
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">من فتح {r.lessonLimit} دروس جديدة أو أكثر في المدة. هذه قرائن لا أدلة: اتصل بالتلميذ قبل أي إجراء.</p>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {WINDOWS.map((w) => (
          <Link
            key={w.hours}
            href={`/exec/watch-risk?hours=${w.hours}`}
            className={`flex min-h-11 items-center justify-center rounded-lg border text-sm font-semibold ${r.windowHours === w.hours ? 'border-primary bg-primary/10 text-primary' : 'bg-card text-muted-foreground'}`}
          >
            {w.label}
          </Link>
        ))}
      </div>
      {r.rows.length === 0 ? (
        <p className="flex flex-col items-center gap-2 rounded-xl border border-dashed bg-card p-6 text-center text-sm text-muted-foreground">
          <ShieldCheck className="size-6" /> لا نشاط مشبوه في هذه المدة.
        </p>
      ) : (
        WATCH_RISK_KINDS.filter((k) => r.rows.some((m) => m.kind === k)).map((k) => (
          <section key={k} className="space-y-2">
            <h2 className="flex items-center gap-2 font-bold">
              <Badge variant={KIND_BADGE[k]}>{WATCH_RISK_KIND_AR[k]}</Badge>
              <span className="text-sm font-normal text-muted-foreground">({r.rows.filter((m) => m.kind === k).length})</span>
            </h2>
            <p className="text-xs text-muted-foreground">{WATCH_RISK_KIND_HINT[k]}</p>
            <ul className="divide-y rounded-xl border bg-card">
              {r.rows
                .filter((m) => m.kind === k)
                .map((m) => (
                  <li key={m.userId}>
                    <Link href={`/exec/students/${m.userId}`} className="flex items-center gap-3 p-3 active:bg-muted" data-testid="exec-watch-risk-row">
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="truncate font-semibold">{m.fullName || '—'}</p>
                        <p className="truncate text-xs text-muted-foreground" dir="ltr">
                          {m.phone ?? m.email}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {m.newLessons} درس جديد · {duration(m.seconds)} مشاهدة · {m.devices} جهاز
                          {m.takeovers ? ` · ${m.takeovers} إغلاق لجلسات أخرى` : ''}
                        </p>
                        <p className="text-xs text-muted-foreground">آخر نشاط {formatDateTime(m.lastAt)}</p>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <Badge variant={m.level === 'HIGH' ? 'destructive' : 'warning'}>{m.level === 'HIGH' ? 'عالٍ' : 'متوسط'}</Badge>
                        <ChevronLeft className="size-4 text-muted-foreground" />
                      </div>
                    </Link>
                  </li>
                ))}
            </ul>
          </section>
        ))
      )}
    </div>
  )
}
