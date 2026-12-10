'use client'

import { ArrowDown, ArrowUp, FileText, GripVertical, Pencil, PlayCircle, Plus } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, useTransition } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { toast } from '@/components/ui/toast'
import { moveCourseLessonAction, reorderCourseLessonsAction, setCourseLessonPublishedAction } from '@/server/actions/course-lessons.actions'

export interface PanelLesson {
  id: string
  title: string
  published: boolean
  hasPdf: boolean
  video: string | null
}

/** دروس الدورة مرتّبة: أضف، عدّل، قدّم/أخّر، انشر/أخفِ — للمشرف ولرافع المحتوى */
export function CourseLessonsPanel({ courseId, basePath, lessons: initial }: { courseId: string; basePath: string; lessons: PanelLesson[] }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  // السحب (10 ديسمبر 2026): اضغط على المقبض ⋮⋮ واسحب الدرس إلى مكانه، على الهاتف والحاسوب؛ يُحفظ الترتيب عند الإفلات
  const [lessons, setLessons] = useState(initial)
  const [dragId, setDragId] = useState<string | null>(null)
  const listRef = useRef<HTMLOListElement>(null)
  const startOrder = useRef<string[]>([])
  useEffect(() => setLessons(initial), [initial])
  const onGripDown = (e: React.PointerEvent<HTMLButtonElement>, id: string) => {
    if (pending) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    startOrder.current = lessons.map((l) => l.id)
    setDragId(id)
  }
  const onGripMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragId || !listRef.current) return
    const rows = [...listRef.current.querySelectorAll<HTMLElement>('[data-lesson-row]')]
    const from = lessons.findIndex((l) => l.id === dragId)
    // المكان الجديد: أول صف يقع منتصفه تحت الإصبع
    let to = rows.findIndex((r) => {
      const b = r.getBoundingClientRect()
      return e.clientY < b.top + b.height / 2
    })
    if (to === -1) to = rows.length - 1
    else if (to > from) to -= 1
    if (to === from || from < 0) return
    const next = [...lessons]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved!)
    setLessons(next)
  }
  const onGripUp = () => {
    if (!dragId) return
    setDragId(null)
    const order = lessons.map((l) => l.id)
    if (order.every((id, i) => id === startOrder.current[i])) return
    run(() => reorderCourseLessonsAction(courseId, order))
  }
  const run = (fn: () => Promise<{ ok: boolean; error?: { message: string } }>) =>
    start(async () => {
      const r = await fn()
      if (!r.ok) toast('error', r.error?.message ?? 'تعذّر')
      router.refresh()
    })
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <div>
          <CardTitle>دروس الدورة</CardTitle>
          <CardDescription>كل درس: ملف PDF وفيديو. يظهر للتلاميذ المشتركين بهذا الترتيب. لتغيير الترتيب اسحب الدرس من المقبض ⋮⋮.</CardDescription>
        </div>
        <Button asChild>
          <Link href={`${basePath}/lessons/new`}>
            <Plus className="size-4" /> أضف درسًا
          </Link>
        </Button>
      </CardHeader>
      <CardContent>
        {lessons.length === 0 ? (
          <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">لا دروس بعد. اضغط «أضف درسًا» وارفع ملف PDF والفيديو.</p>
        ) : (
          <ol ref={listRef} className="divide-y rounded-lg border">
            {lessons.map((l, i) => (
              <li key={l.id} data-lesson-row className={`flex flex-wrap items-center gap-2 p-2.5 text-sm transition-colors ${dragId === l.id ? 'bg-primary/10 shadow-soft' : ''}`}>
                <button
                  type="button"
                  aria-label="اسحب لتغيير الترتيب"
                  className="flex size-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground hover:bg-muted active:cursor-grabbing"
                  onPointerDown={(e) => onGripDown(e, l.id)}
                  onPointerMove={onGripMove}
                  onPointerUp={onGripUp}
                  onPointerCancel={onGripUp}
                >
                  <GripVertical className="size-4" />
                </button>
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground tabular-nums">{i + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{l.title}</span>
                  <span className="mt-0.5 flex flex-wrap gap-1">
                    {l.hasPdf ? <Badge variant="secondary"><FileText className="size-3" /> PDF</Badge> : null}
                    {l.video ? <Badge variant="secondary"><PlayCircle className="size-3" /> فيديو</Badge> : null}
                    {l.published ? <Badge variant="success">منشور</Badge> : <Badge variant="warning">مسودة</Badge>}
                  </span>
                </span>
                <span className="flex items-center gap-1">
                  <Button size="icon" variant="ghost" aria-label="تقديم" disabled={pending || i === 0} onClick={() => run(() => moveCourseLessonAction(courseId, l.id, 'up'))}>
                    <ArrowUp className="size-4" />
                  </Button>
                  <Button size="icon" variant="ghost" aria-label="تأخير" disabled={pending || i === lessons.length - 1} onClick={() => run(() => moveCourseLessonAction(courseId, l.id, 'down'))}>
                    <ArrowDown className="size-4" />
                  </Button>
                  <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => setCourseLessonPublishedAction(courseId, l.id, !l.published))}>
                    {l.published ? 'أخفِ' : 'انشر'}
                  </Button>
                  <Button asChild size="sm" variant="outline">
                    <Link href={`${basePath}/lessons/${l.id}`}>
                      <Pencil className="size-3.5" /> تعديل
                    </Link>
                  </Button>
                </span>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  )
}
