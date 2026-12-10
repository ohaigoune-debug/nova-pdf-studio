import { ArrowLeft, ArrowRight, BookOpen, Heart, TrendingUp, ClipboardList, Clock, FolderOpen, Gamepad2, ListChecks, MessagesSquare, PlayCircle, type LucideIcon } from 'lucide-react'
import { ContentTypeIcon } from '@/components/student/content-type-icon'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { CourseLandingView } from '@/components/academy/course-landing'
import { LiveDoor } from '@/components/live/live-door'
import { TermsGate } from '@/components/courses/terms-gate'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, PageHeader } from '@/components/ui/misc'
import { tEnum } from '@/i18n'
import { countArForms as countAr } from '@/lib/arabic-count'
import { formatDate } from '@/lib/utils'
import { requirePageActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { isAppError } from '@/server/lib/errors'
import { courseLanding } from '@/server/services/academy-catalog.service'
import type { SectionItem } from '@/server/lib/course-sections'
import { COURSE_DOOR_LABELS_AR, groupIntoDoors, type ContentDoorId } from '@/server/lib/course-doors'
import { practiceCountsFor } from '@/server/services/lesson-practice.service'
import { courseHome, type CourseContentItem } from '@/server/services/courses.service'
import { favoriteIdsFor } from '@/server/services/favorites.service'
import { upcomingForStudent } from '@/server/services/live.service'
import { isPathHidden } from '@/lib/student-menu'
import { studentHiddenPaths } from '@/server/services/ios-only.service'
import { bookUpgradeOffer, courseBookStateById, courseDigitalStateById } from '@/server/services/course-purchase.service'

export const dynamic = 'force-dynamic'

/** الأبواب الأربعة ذات المحتوى (الأبواب الستّة: قرار المالك 2026-11-13 و27 نوفمبر) */
const DOOR_UI: Record<ContentDoorId, { icon: LucideIcon; tone: string; count: (n: number) => string; empty: string }> = {
  recorded: { icon: PlayCircle, tone: 'bg-warning/10 text-warning', count: (n) => countAr(n, ['حصة واحدة', 'حصتان', 'حصص', 'حصة']), empty: 'لا حصص مسجلة بعد. تظهر هنا الدروس وتسجيلات الحصص المباشرة.' },
  files: { icon: FolderOpen, tone: 'bg-cyan/10 text-cyan', count: (n) => countAr(n, ['ملف واحد', 'ملفان', 'ملفات', 'ملفًا']), empty: 'لا ملفات بعد.' },
  exams: { icon: ClipboardList, tone: 'bg-destructive/10 text-destructive', count: (n) => countAr(n, ['ملف واحد', 'ملفان', 'ملفات', 'ملفًا']), empty: 'لا فروض ولا اختبارات بعد.' },
  practice: { icon: ListChecks, tone: 'bg-success/10 text-success', count: (n) => countAr(n, ['تمرين واحد', 'تمرينان', 'تمارين', 'تمرينًا']), empty: 'لا تمارين بعد. نتائجك وتقدّمك في الزر أدناه.' }
}

/** قائمة قسم: شارة برقم الحصة إن وُجد، وإلا أيقونة النوع */
function SectionList({ items, from, favs }: { items: SectionItem<CourseContentItem>[]; from?: string; favs?: Set<string> }) {
  return (
    <ul className="divide-y rounded-lg border">
      {items.map((c) => (
        <li key={c.id}>
          <Link href={from ? `${c.href}?${from}` : c.href} className="flex items-center gap-3 p-3 text-sm transition-colors hover:bg-muted/60">
            {c.session !== null ? (
              <span className="flex size-9 shrink-0 flex-col items-center justify-center rounded-full bg-primary text-primary-foreground" aria-label={`الحصة ${c.session}`}>
                <span className="text-[9px] leading-none opacity-80">حصة</span>
                <span className="text-sm font-bold leading-none tabular-nums">{c.session}</span>
              </span>
            ) : (
              <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary"><ContentTypeIcon type={c.videoProvider ? 'VIDEO' : c.type} /></span>
            )}
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-1.5 font-semibold">
                <span className="truncate">{c.displayTitle}</span>
                {favs?.has(c.id) ? <Heart className="size-3.5 shrink-0 fill-rose-500 text-rose-500" aria-label="في المفضلة" /> : null}
              </span>
              <span className="block text-xs text-muted-foreground">
                {tEnum('contentTypes', c.type)}
                {c.publishedAt ? ` · ${formatDate(c.publishedAt)}` : ''}
              </span>
            </span>
            <ArrowLeft className="size-4 shrink-0 text-muted-foreground ltr:rotate-180" />
          </Link>
        </li>
      ))}
    </ul>
  )
}

export default async function StudentCoursePage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams?: Promise<{ door?: string }> }) {
  const actor = await requirePageActor('STUDENT')
  // الرابط العربي يصل مرمَّزاً (%D8%AF…) — يُفكّ كما في صفحات الدروس والمتجر، وإلا لا تُوجد الدورة فتظهر صفحة فارغة
  const { slug: rawSlug } = await params
  const doorParam = (await searchParams)?.door
  let slug = rawSlug
  try {
    slug = decodeURIComponent(rawSlug)
  } catch {
    slug = rawSlug
  }
  const db = await getDb()
  let home: Awaited<ReturnType<typeof courseHome>>
  try {
    home = await courseHome(db, actor, slug)
  } catch (err) {
    // غير مشترك أو اشتراك منتهٍ/ملغى: صفحة التعريف (بيانات العرض فقط) بدل 404 — الاكتشاف مفصول عن الوصول.
    if (isAppError(err) && (err.code === 'COURSE_NOT_FOUND' || err.code === 'COURSE_NOT_ENROLLED')) {
      try {
        const landing = await courseLanding(db, actor, slug)
        const [purchase, digital] = await Promise.all([courseBookStateById(db, landing.course.id), courseDigitalStateById(db, landing.course.id)])
        return <CourseLandingView landing={landing} purchase={purchase} digital={digital.purchasable && digital.priceDzd ? { priceDzd: digital.priceDzd } : null} />
      } catch (e2) {
        if (isAppError(e2) && e2.code === 'COURSE_NOT_FOUND') notFound()
        throw e2
      }
    }
    throw err
  }

  if (home.needsTerms) {
    return (
      <>
        <PageHeader title={home.course.title} description="خطوة واحدة قبل الدخول." />
        <TermsGate courseId={home.course.id} slug={home.course.slug} title={home.course.title} termsText={home.course.termsText} />
      </>
    )
  }

  const { course, upcoming, sections, playHref, classroomHref, expiresAt } = home
  const [liveNext, upgrade, hidden] = await Promise.all([
    upcomingForStudent(db, actor)
      .catch(() => [])
      .then((ls) => ls.find((l) => l.courseId === course.id) ?? null),
    // اشترى النسخة الرقمية: يمكنه طلب الكتاب الورقي بدفع الفرق فقط
    bookUpgradeOffer(db, actor, course.id).catch(() => null),
    studentHiddenPaths(db)
  ])
  const showPlay = !isPathHidden('/student/play', hidden)
  const doors = groupIntoDoors(sections)
  // تمارين بنك مدرسة تحت الدروس (22 نوفمبر 2026): تُعدّ في «تمارين QCM» وتُسرد دروسها فيه
  const recordedItems = doors.find((d) => d.id === 'recorded')?.groups.flatMap((g) => g.items) ?? []
  const practiceCounts = await practiceCountsFor(
    db,
    recordedItems.map((i) => i.id)
  )
  const practiceLessons = recordedItems.filter((i) => practiceCounts.get(i.id))
  const practiceLinks = practiceLessons.reduce((n, i) => n + (practiceCounts.get(i.id) ?? 0), 0)
  const count = (id: ContentDoorId) => (doors.find((d) => d.id === id)?.count ?? 0) + (id === 'practice' ? practiceLinks : 0)
  // كل باب يُفتح وحده (قرار المالك، 10 ديسمبر 2026): البلاطة تدخل إلى صفحة الباب بدل النزول إلى قائمة طويلة تجمع كل الأقسام
  const courseBase = `/student/courses/${encodeURIComponent(course.slug)}`
  const openDoor = doors.find((d) => d.id === doorParam) ?? null
  // المفضلة (10 ديسمبر 2026): ما وضع عليه التلميذ قلبًا من دروس هذه الدورة وملفاتها
  const allItems = doors.flatMap((d) => d.groups.flatMap((g) => g.items))
  const favs = await favoriteIdsFor(db, actor, allItems.map((i) => i.id))
  const favItems = allItems.filter((i) => favs.has(i.id))
  const tiles: Array<{ href: string; label: string; hint: string; icon: LucideIcon; tone: string }> = [
    ...(['recorded', 'files', 'exams', 'practice'] as const).map((id) => ({ href: `${courseBase}?door=${id}`, label: COURSE_DOOR_LABELS_AR[id], hint: count(id) ? DOOR_UI[id].count(count(id)) : 'لا شيء بعد', icon: DOOR_UI[id].icon, tone: DOOR_UI[id].tone })),
    { href: `${courseBase}?door=favorites`, label: 'المفضلة', hint: favItems.length ? countAr(favItems.length, ['عنصر واحد', 'عنصران', 'عناصر', 'عنصرًا']) : 'ضع قلبًا على أي درس', icon: Heart, tone: 'bg-rose-500/10 text-rose-500' },
    { href: classroomHref, label: COURSE_DOOR_LABELS_AR.classroom, hint: 'أسئلة ومناقشات مع أستاذك', icon: MessagesSquare, tone: 'bg-[#5925DC]/10 text-[#5925DC] dark:text-[#BDB4FE]' }
  ]
  if (doorParam === 'favorites') {
    return (
      <div className="space-y-5">
        <Link href={courseBase} className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">
          <ArrowRight className="size-4 ltr:rotate-180" /> {course.title}
        </Link>
        <Card id="favorites">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Heart className="size-5 fill-rose-500 text-rose-500" /> المفضلة
              <Badge variant="secondary">{favItems.length}</Badge>
            </CardTitle>
            <CardDescription>الدروس والملفات التي وضعت عليها قلبًا. اضغط القلب في صفحة الدرس لإضافته أو إزالته.</CardDescription>
          </CardHeader>
          <CardContent>
            {favItems.length ? <SectionList items={favItems} from={`course=${encodeURIComponent(course.slug)}&door=favorites`} favs={favs} /> : <p className="text-sm text-muted-foreground">لا شيء في المفضلة بعد. افتح أي درس واضغط «أضف إلى المفضلة».</p>}
          </CardContent>
        </Card>
      </div>
    )
  }
  if (openDoor) {
    return (
      <div className="space-y-5">
        <Link href={courseBase} className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">
          <ArrowRight className="size-4 ltr:rotate-180" /> {course.title}
        </Link>
        <DoorCard d={openDoor} count={count(openDoor.id)} practiceLessons={practiceLessons} playHref={playHref} showPlay={showPlay} courseSlug={course.slug} favs={favs} />
      </div>
    )
  }
  const later = upcoming.filter((u) => u.id !== liveNext?.id).slice(0, 3)
  return (
    <div className="space-y-5">
      <Link href="/student/courses" className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">
        <ArrowRight className="size-4 ltr:rotate-180" /> دوراتي
      </Link>

      {/* الغلاف مصغّرًا بجانب العنوان: الأبواب أولًا (التصوّر المعتمد، 21 نوفمبر 2026) */}
      <header className="flex items-center gap-3">
        {course.coverUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={course.coverUrl} alt="" className="size-[76px] shrink-0 rounded-[14px] border-2 border-[#C29B45] bg-[#0F2544] object-cover sm:size-24" />
        ) : null}
        <div className="min-w-0">
          <h1 className="font-heading text-[21px] font-bold leading-snug sm:text-2xl">{course.title}</h1>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>
              {course.teacherName} · {course.season}
            </span>
            {expiresAt || course.accessEndsOn ? (
              <Badge variant="secondary">
                <Clock className="size-3" /> حتى {formatDate(expiresAt ?? course.accessEndsOn)}
              </Badge>
            ) : null}
          </p>
        </div>
      </header>

      {upgrade ? (
        <Alert tone="info" title="تريد الكتاب الورقي أيضًا؟">
          <span className="flex flex-wrap items-center justify-between gap-3">
            <span>
              اشتركت بالنسخة الرقمية. اطلب كتاب «{upgrade.bookTitle}» وادفع الفرق فقط: <strong className="tabular-nums">{upgrade.priceDzd} دج</strong> + التوصيل.
            </span>
            <Button asChild size="sm">
              <Link href={`/student/courses/${encodeURIComponent(course.slug)}/order`}>
                <BookOpen className="size-4" /> اطلب الكتاب
              </Link>
            </Button>
          </span>
        </Alert>
      ) : null}

      {/* الباب الأول: الحصص المباشرة — عدّ تنازلي وزرّ «انضمّ» يُفتح قبل الموعد بربع ساعة */}
      <LiveDoor
        session={liveNext ? { ...liveNext, startsAt: liveNext.startsAt.toISOString() } : null}
        later={(liveNext ? later : upcoming.slice(0, 3)).map((u) => ({ id: u.id, title: u.title, startsAt: u.startsAt.toISOString(), durationMinutes: u.durationMinutes }))}
        serverNow={Date.now()}
      />

      {/* الأبواب الأربعة الأخرى: المسجلة، الملفات، تمارين QCM، المنتدى — ظاهرة دائمًا ولو فارغة */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {tiles.map((item) => (
          <Link key={item.href} href={item.href} className="flex min-h-[112px] flex-col justify-between gap-3 rounded-[20px] border bg-card p-4 shadow-soft transition-colors hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <span className={`flex size-[52px] items-center justify-center rounded-2xl ${item.tone}`}>
              <item.icon className="size-7" />
            </span>
            <span className="min-w-0">
              <span className="block text-base font-bold leading-snug">{item.label}</span>
              <span className="block truncate text-xs text-muted-foreground">{item.hint}</span>
            </span>
          </Link>
        ))}
      </div>

      {course.description ? <p className="text-sm leading-relaxed text-muted-foreground">{course.description}</p> : null}

    </div>
  )
}

/** صفحة باب واحد: قائمته فقط، دون بقية الأقسام */
function DoorCard({ d, count, practiceLessons, playHref, showPlay, courseSlug, favs }: { d: ReturnType<typeof groupIntoDoors<CourseContentItem>>[number]; count: number; practiceLessons: SectionItem<CourseContentItem>[]; playHref: string; showPlay: boolean; courseSlug: string; favs: Set<string> }) {
  const ui = DOOR_UI[d.id]
  // يعود التلميذ من الدرس إلى هذا الباب نفسه
  const from = `course=${encodeURIComponent(courseSlug)}&door=${d.id}`
  return (
    <Card id={d.id}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ui.icon className="size-5 text-primary" /> {d.label}
          <Badge variant="secondary">{count}</Badge>
        </CardTitle>
        {d.id === 'recorded' ? <CardDescription>بترتيب الحصص: الحصة 1 ثم 2 ثم 3… تُشاهَد داخل المنصة فقط وتختفي بعد انتهاء الدورة.</CardDescription> : null}
      </CardHeader>
      <CardContent className="space-y-4">
        {d.id === 'practice' && practiceLessons.length ? (
          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-muted-foreground">تمارين تحت الدروس (بنك مدرسة)</h3>
            <SectionList items={practiceLessons} from={from} favs={favs} />
          </div>
        ) : null}
        {count === 0 ? (
          <p className="text-sm text-muted-foreground">{ui.empty}</p>
        ) : d.count === 0 ? null : (
          d.groups.map((g) => (
            <div key={g.id} className="space-y-2">
              {d.groups.length > 1 ? <h3 className="text-sm font-semibold text-muted-foreground">{g.label}</h3> : null}
              <SectionList items={g.items} from={from} favs={favs} />
            </div>
          ))
        )}
        {d.id === 'practice' ? (
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href="/student/progress">
                <TrendingUp className="size-4" /> نتائجي وتقدمي
              </Link>
            </Button>
            {showPlay ? (
              <Button asChild variant="outline" size="sm">
                <Link href={playHref}>
                  <Gamepad2 className="size-4" /> التدريب PLAY
                </Link>
              </Button>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}
