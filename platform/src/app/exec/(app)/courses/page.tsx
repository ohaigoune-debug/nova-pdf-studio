import { ChevronLeft, KeyRound } from 'lucide-react'
import Link from 'next/link'
import { Badge } from '@/components/ui/badge'
import { getCurrentActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { listCoursesAdmin } from '@/server/services/courses.service'

export const dynamic = 'force-dynamic'

const STATUS_AR: Record<string, string> = { DRAFT: 'مسودّة', PUBLISHED: 'منشورة', ARCHIVED: 'مؤرشفة' }

/** «الدورات»: كل دورة بعدد مشتركيها؛ منها التفعيل اليدوي لتلميذ، وتوليد الأكواد */
export default async function ExecCoursesPage() {
  const actor = (await getCurrentActor())!
  const courses = (await listCoursesAdmin(await getDb(), actor)).filter((c) => c.status !== 'ARCHIVED')
  return (
    <div className="space-y-4">
      <Link href="/exec/courses/codes" className="flex h-12 items-center justify-center gap-2 rounded-xl bg-primary font-bold text-primary-foreground">
        <KeyRound className="size-5" /> توليد أكواد التفعيل
      </Link>
      <ul className="divide-y rounded-xl border bg-card">
        {courses.map((c) => (
          <li key={c.id}>
            <Link href={`/exec/courses/${c.id}`} className="flex items-center gap-3 p-3 active:bg-muted">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-semibold leading-snug">{c.title}</p>
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <Badge variant={c.status === 'PUBLISHED' ? 'success' : 'muted'}>{STATUS_AR[c.status] ?? c.status}</Badge>
                  <span>{c.activeEnrollments} مشترك</span>
                  {c.upcomingSessions ? <span>· {c.upcomingSessions} حصة مباشرة قادمة</span> : null}
                </div>
              </div>
              <ChevronLeft className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}
