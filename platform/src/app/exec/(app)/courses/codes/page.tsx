import { ArrowRight } from 'lucide-react'
import Link from 'next/link'
import { CourseCodesPanel } from '@/components/courses/course-codes-panel'
import { getCurrentActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { listCourseCodeBatches } from '@/server/services/course-codes.service'
import { listCoursesAdmin } from '@/server/services/courses.service'

export const dynamic = 'force-dynamic'

/** توليد أكواد التفعيل (دفعة لدورة)، وتعطيل دفعة ضاعت، والبحث عن كود «مستعمل». تحرير الكود للمشرف وحده. */
export default async function ExecCodesPage({ searchParams }: { searchParams: Promise<{ course?: string }> }) {
  const actor = (await getCurrentActor())!
  const sp = await searchParams
  const db = await getDb()
  const [courses, batches] = await Promise.all([listCoursesAdmin(db, actor), listCourseCodeBatches(db, actor)])
  const live = courses.filter((c) => c.status !== 'ARCHIVED')
  return (
    <div className="space-y-4">
      <Link href="/exec/courses" className="inline-flex items-center gap-1 text-sm text-muted-foreground">
        <ArrowRight className="size-4" /> الدورات
      </Link>
      <CourseCodesPanel
        courses={live.map((c) => ({ id: c.id, title: c.title }))}
        defaultCourseId={live.some((c) => c.id === sp.course) ? sp.course : undefined}
        batches={batches.map((b) => ({ ...b, expiresAt: b.expiresAt ? b.expiresAt.toISOString() : null, createdAt: b.createdAt.toISOString() }))}
        canRelease={false}
      />
    </div>
  )
}
