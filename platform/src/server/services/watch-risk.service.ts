/**
 * نشاط مشبوه — «المشاهدة السريعة» (19 ديسمبر 2026، طلب المالك):
 * من يفتح عددًا كبيرًا من دروس الفيديو لأول مرة في مدة قصيرة (نمط من يصوّر الدورة كلها ثم يسرّبها).
 *
 * المصدر: جدول media_views الذي تغذّيه نبضة المشاهدة (كل 45 ثانية) — بلا جدول جديد ولا هجرة.
 * ما نعرفه من النبضة: الدرس، وقت أول فتح، آخر نبضة، الثواني، عنوان IP، مفتاح الجهاز.
 * تنبيه: في فيديو Bunny (الإطار المضمَّن) الثواني هي مدة بقاء صفحة الدرس مفتوحة وظاهرة، لا موضع التشغيل الحقيقي.
 *
 * النتيجة قرينة للمراجعة البشرية لا دليل: تلميذ يراجع ليلة الامتحان قد يشبه المسرِّب. لا إجراء آلي هنا.
 * للمشرف العام والمدير التنفيذي.
 *
 * الجولة الثانية (19 ديسمبر 2026): كل حالة تُصنَّف في نوع واحد حتى لا يختلط «تصوير محتمل» بـ«فتح دون مشاهدة»
 * (الذي يكون غالبًا تصفحًا أو فيديو لا يشتغل)، مع قرائن: المشاهدة الليلية، الدروس المتتابعة بلا فواصل،
 * وعدد مرات «أغلق الجلسات الأخرى» (من سجل التدقيق media.takeover).
 */
import { and, eq, gte, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm'
import type { Db } from '@/server/db/connect'
import { auditLogs, content, mediaViews, profiles, users, userEmailText } from '@/server/db/schema'
import { assertRole, type Actor } from '@/server/lib/actor'
import { MEDIA_TAKEOVER_ACTION } from './media.service'

/** المدد المتاحة في الصفحة (بالساعات) */
export const WATCH_RISK_WINDOWS = [24, 48, 168] as const
/** حدّ «دروس جديدة في المدة» المتاح في الصفحة */
export const WATCH_RISK_LESSON_LIMITS = [4, 6, 8, 10, 15] as const
export const WATCH_RISK_DEFAULT_WINDOW = 24
export const WATCH_RISK_DEFAULT_LESSONS = 6
/** درس فُتح أقل من هذه الثواني = «فُتح دون مشاهدة» */
export const SKIM_SECONDS = 60
/** درس شوهد هذه الثواني أو أكثر = «درس طويل» (يكفي لتصويره) */
export const LONG_LESSON_SECONDS = 10 * 60
/** فاصل أقصى بين نهاية درس وبداية التالي ليُعدّا متتابعين */
const CHAIN_GAP_MS = 5 * 60_000
/** ساعات الليل بتوقيت الجزائر (UTC+1 ثابت): من منتصف الليل إلى ما قبل السادسة */
const NIGHT_FROM = 0
const NIGHT_TO = 6
const MEDIUM_SCORE = 40
const HIGH_SCORE = 70
const MAX_ROWS = 100
const MAX_LESSONS_SHOWN = 40
/** أقصى عدد حسابات تُفحص تفصيلًا في الطلب الواحد (الأكثر دروسًا أولًا) */
const MAX_CANDIDATES = 500

export type WatchRiskLevel = 'HIGH' | 'MEDIUM'
/** نوع الحالة، من الأخطر على التسريب إلى الأقل */
export type WatchRiskKind = 'RECORDING' | 'SHARING' | 'RUSH' | 'SKIM'
export const WATCH_RISK_KINDS: readonly WatchRiskKind[] = ['RECORDING', 'SHARING', 'RUSH', 'SKIM']
export const WATCH_RISK_KIND_AR: Record<WatchRiskKind, string> = {
  RECORDING: 'تصوير محتمل',
  SHARING: 'حساب مشترك محتمل',
  RUSH: 'مشاهدة سريعة',
  SKIM: 'فتح دون مشاهدة'
}
/** ما يُنصح به لكل نوع (يُعرض تحت عنوانه) */
export const WATCH_RISK_KIND_HINT: Record<WatchRiskKind, string> = {
  RECORDING: 'دروس كثيرة شوهدت طويلًا في مدة قصيرة: النمط الأقرب لمن يصوّر الدورة. راجع ملفه في كشف التسريب.',
  SHARING: 'أجهزة أو شبكات متعددة تتناوب على الحساب. اتصل بصاحبه قبل أي إجراء.',
  RUSH: 'دروس جديدة كثيرة دون وقت مشاهدة طويل. يُتابَع ولا يُعطَّل.',
  SKIM: 'دروس فُتحت ثوانيَ فقط: غالبًا تصفح أو فيديو لا يشتغل عنده. اتصل به واسأله إن كان الفيديو يعمل.'
}

export interface WatchRiskOptions {
  windowHours?: number
  lessonLimit?: number
  now?: Date
}

export interface WatchRiskMetrics {
  /** دروس فيديو فُتحت لأول مرة داخل المدة */
  newLessons: number
  /** مجموع ثواني مشاهدتها */
  seconds: number
  /** منها ما فُتح أقل من دقيقة */
  skimmed: number
  /** الساعات بين أول درس جديد وآخر نبضة */
  spanHours: number
  distinctIps: number
  devices: number
  /** عمر الحساب بالساعات عند آخر نشاط */
  accountAgeHours: number
  /** دروس جديدة شوهد كلٌّ منها 10 دقائق أو أكثر */
  longLessons: number
  /** دروس جديدة فُتحت ليلًا (منتصف الليل إلى السادسة بتوقيت الجزائر) */
  nightLessons: number
  /** أطول سلسلة دروس طويلة متتابعة بلا فاصل يُذكر */
  chain: number
  /** مرات «أغلق الجلسات الأخرى» التي طردت جهازًا آخر فعلًا */
  takeovers: number
}

export interface WatchRiskScore {
  score: number
  level: WatchRiskLevel | null
  kind: WatchRiskKind
  reasons: string[]
}

function hoursLabel(h: number): string {
  if (h < 1) return 'أقل من ساعة'
  const r = Math.round(h)
  return r === 1 ? 'ساعة واحدة' : r === 2 ? 'ساعتين' : r <= 10 ? `${r} ساعات` : `${r} ساعة`
}

function lessonsLabel(n: number): string {
  return n <= 10 ? `${n} دروس جديدة` : `${n} درسًا جديدًا`
}

/** يطبّع اختيار الصفحة إلى قيمة مسموح بها */
export function normalizeWatchRiskOptions(o: WatchRiskOptions = {}): { windowHours: number; lessonLimit: number } {
  const windowHours = (WATCH_RISK_WINDOWS as readonly number[]).includes(o.windowHours ?? NaN) ? o.windowHours! : WATCH_RISK_DEFAULT_WINDOW
  const lessonLimit = (WATCH_RISK_LESSON_LIMITS as readonly number[]).includes(o.lessonLimit ?? NaN) ? o.lessonLimit! : WATCH_RISK_DEFAULT_LESSONS
  return { windowHours, lessonLimit }
}

/**
 * نوع الحالة. الترتيب مقصود: ما يدلّ على التصوير أولًا، ثم تقاسم الحساب، ثم الفتح دون مشاهدة، والباقي «مشاهدة سريعة».
 */
export function watchRiskKind(m: WatchRiskMetrics, lessonLimit: number): WatchRiskKind {
  const half = Math.max(3, Math.ceil(lessonLimit / 2))
  if (m.longLessons >= lessonLimit) return 'RECORDING'
  // تغيّر عنوان IP وحده طبيعي على شبكة الهاتف، فلا يكفي: المعتبر تعدّد الأجهزة وطرد بعضها بعضًا
  if (m.takeovers >= 3 || m.devices >= 3 || (m.devices >= 2 && m.takeovers >= 1)) return 'SHARING'
  if (m.skimmed >= half && m.skimmed * 2 >= m.newLessons) return 'SKIM'
  return 'RUSH'
}

/**
 * درجة الخطر (0–100) وأسبابها ونوعها. دالة خالصة ليسهل اختبارها وتعديل أوزانها.
 * - بلوغ حدّ الدروس الجديدة وحده = «متوسط»؛ ضعف الحدّ وحده = «عالٍ».
 * - الباقي قرائن مساندة: ساعات كثيرة، دروس فُتحت دون مشاهدة، كلها في ساعات قليلة، حساب جديد، شبكات/أجهزة متعددة،
 *   مشاهدة ليلية، دروس متتابعة بلا فواصل، تكرار «أغلق الجلسات الأخرى».
 * - «فتح دون مشاهدة» لا يتجاوز «متوسط»: لم يُشاهَد شيء يمكن تصويره.
 */
export function scoreWatchRisk(m: WatchRiskMetrics, windowHours: number, lessonLimit: number): WatchRiskScore {
  let score = 0
  const reasons: string[] = []
  const half = Math.max(3, Math.ceil(lessonLimit / 2))
  const hitLimit = m.newLessons >= lessonLimit
  if (m.newLessons >= lessonLimit * 2) {
    score += 70
    reasons.push(`فتح ${lessonsLabel(m.newLessons)} (ضعف الحدّ ${lessonLimit} أو أكثر)`)
  } else if (hitLimit) {
    score += 50
    reasons.push(`فتح ${lessonsLabel(m.newLessons)} (الحدّ ${lessonLimit})`)
  }
  // 6 ساعات مشاهدة لكل 24 ساعة من المدة = كثير؛ 10 = غير معقول
  const days = windowHours / 24
  const hours = m.seconds / 3600
  if (hours >= 10 * days) {
    score += 35
    reasons.push(`${hoursLabel(hours)} مشاهدة في المدة`)
  } else if (hours >= 6 * days) {
    score += 20
    reasons.push(`${hoursLabel(hours)} مشاهدة في المدة`)
  }
  if (m.chain >= 4) {
    score += 15
    reasons.push(`${m.chain} دروس متتابعة بلا فواصل`)
  }
  if (m.nightLessons >= half) {
    score += 10
    reasons.push(`${m.nightLessons} دروس بين منتصف الليل والسادسة صباحًا`)
  }
  if (m.skimmed >= half) {
    score += 30
    reasons.push(`${m.skimmed} دروس فُتحت أقل من دقيقة (فتح دون مشاهدة)`)
  }
  if (hitLimit && m.spanHours <= 3) {
    score += 15
    reasons.push(`كلها خلال ${hoursLabel(m.spanHours)}`)
  }
  if (hitLimit && m.accountAgeHours <= 72) {
    score += 10
    reasons.push('حساب جديد (أقل من 3 أيام)')
  }
  if (m.distinctIps >= 3) {
    score += 10
    reasons.push(`${m.distinctIps} شبكات مختلفة (IP)`)
  }
  if (m.devices >= 2) {
    score += 10
    reasons.push(`${m.devices} أجهزة`)
  }
  if (m.takeovers >= 3) {
    score += 10
    reasons.push(`ضغط «أغلق الجلسات الأخرى» ${m.takeovers} مرات`)
  }
  score = Math.min(100, score)
  const kind = watchRiskKind(m, lessonLimit)
  let level: WatchRiskLevel | null = score >= HIGH_SCORE ? 'HIGH' : score >= MEDIUM_SCORE ? 'MEDIUM' : null
  if (kind === 'SKIM' && level === 'HIGH') level = 'MEDIUM'
  return { score, level, kind, reasons }
}

/** ساعة اليوم بتوقيت الجزائر (UTC+1 ثابت، بلا توقيت صيفي) */
function algiersHour(d: Date): number {
  return (d.getUTCHours() + 1) % 24
}

/** قرائن التتابع والليل من قائمة الدروس مرتبةً بوقت الفتح */
export function lessonPatterns(lessons: { firstAt: Date; lastAt: Date; seconds: number }[]): { longLessons: number; nightLessons: number; chain: number } {
  let chain = 0
  let run = 0
  let prev: { lastAt: Date } | null = null
  for (const l of lessons) {
    if (l.seconds >= LONG_LESSON_SECONDS) {
      run = prev && l.firstAt.getTime() - prev.lastAt.getTime() <= CHAIN_GAP_MS ? run + 1 : 1
      prev = l
    } else {
      run = 0
      prev = null
    }
    if (run > chain) chain = run
  }
  return {
    longLessons: lessons.filter((l) => l.seconds >= LONG_LESSON_SECONDS).length,
    nightLessons: lessons.filter((l) => {
      const h = algiersHour(l.firstAt)
      return h >= NIGHT_FROM && h < NIGHT_TO
    }).length,
    chain
  }
}

export interface WatchRiskRow extends WatchRiskMetrics, WatchRiskScore {
  level: WatchRiskLevel
  userId: string
  /** رمز الحساب (أول 8 خانات) — يُلصق في «كشف التسريب» */
  code: string
  fullName: string
  email: string
  phone: string | null
  status: string
  createdAt: Date
  firstAt: Date
  lastAt: Date
  lessons: { title: string; firstAt: Date; seconds: number }[]
}

export interface WatchRiskResult {
  windowHours: number
  lessonLimit: number
  since: Date
  rows: WatchRiskRow[]
  high: number
  medium: number
  /** عدد الحالات في كل نوع */
  byKind: Record<WatchRiskKind, number>
  truncated: boolean
}

/** التلاميذ الذين تجاوزت مشاهدتهم الحدّ في المدة، مرتّبين بالنوع (الأخطر على التسريب أولًا) ثم بالدرجة */
export async function listWatchRisk(db: Db, actor: Actor, options: WatchRiskOptions = {}): Promise<WatchRiskResult> {
  assertRole(actor, 'SUPER_ADMIN', 'EXECUTIVE')
  const { windowHours, lessonLimit } = normalizeWatchRiskOptions(options)
  const now = options.now ?? new Date()
  const since = new Date(now.getTime() - windowHours * 3_600_000)
  const zeroKinds = (): Record<WatchRiskKind, number> => ({ RECORDING: 0, SHARING: 0, RUSH: 0, SKIM: 0 })
  const empty: WatchRiskResult = { windowHours, lessonLimit, since, rows: [], high: 0, medium: 0, byKind: zeroKinds(), truncated: false }

  // 1) دروس الفيديو التي فتحها كل تلميذ على جهاز ما داخل المدة (مجمّعة لكل تلميذ ودرس)
  const firstAtSql = sql<Date>`min(${mediaViews.startedAt})`
  const pairs = await db
    .select({
      userId: mediaViews.userId,
      contentId: mediaViews.contentId,
      title: content.title,
      firstAt: firstAtSql,
      lastAt: sql<Date>`max(${mediaViews.lastSeenAt})`,
      seconds: sql<number>`coalesce(sum(${mediaViews.secondsWatched}), 0)::int`
    })
    .from(mediaViews)
    .innerJoin(content, eq(content.id, mediaViews.contentId))
    .innerJoin(users, eq(users.id, mediaViews.userId))
    .where(and(gte(mediaViews.startedAt, since), isNotNull(content.videoProvider), eq(users.role, 'STUDENT'), isNull(users.deletedAt)))
    .groupBy(mediaViews.userId, mediaViews.contentId, content.title)
  if (pairs.length === 0) return empty

  // أقلّ ما يستحق الفحص: نصف الحدّ (قرائن «الفتح دون مشاهدة» قد تكفي مع الساعات)
  const floor = Math.max(3, Math.ceil(lessonLimit / 2))
  const perUser = new Map<string, typeof pairs>()
  for (const p of pairs) {
    const list = perUser.get(p.userId)
    if (list) list.push(p)
    else perUser.set(p.userId, [p])
  }
  let candidateIds = [...perUser.entries()]
    .filter(([, list]) => list.length >= floor)
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, MAX_CANDIDATES)
    .map(([id]) => id)
  if (candidateIds.length === 0) return empty

  // 2) ما شاهده المرشّحون قبل المدة يُستبعد: إعادة مشاهدة درس قديم ليست «درسًا جديدًا»
  const seenBefore = await db
    .selectDistinct({ userId: mediaViews.userId, contentId: mediaViews.contentId })
    .from(mediaViews)
    .where(and(inArray(mediaViews.userId, candidateIds), lt(mediaViews.startedAt, since)))
  const old = new Set(seenBefore.map((r) => `${r.userId}:${r.contentId}`))
  const fresh = new Map<string, typeof pairs>()
  for (const id of candidateIds) {
    const list = perUser.get(id)!.filter((p) => !old.has(`${p.userId}:${p.contentId}`))
    if (list.length >= floor) fresh.set(id, list)
  }
  candidateIds = [...fresh.keys()]
  if (candidateIds.length === 0) return empty

  // 3) الحساب والشبكات والأجهزة ومرات «أغلق الجلسات الأخرى»
  const [accounts, nets, kicks] = await Promise.all([
    db
      .select({ id: users.id, email: userEmailText, status: users.status, createdAt: users.createdAt, fullName: profiles.fullName, phone: profiles.phone })
      .from(users)
      .leftJoin(profiles, eq(profiles.userId, users.id))
      .where(inArray(users.id, candidateIds)),
    db
      .select({ userId: mediaViews.userId, ips: sql<number>`count(distinct ${mediaViews.ip})::int`, devices: sql<number>`count(distinct ${mediaViews.viewerKey})::int` })
      .from(mediaViews)
      .where(and(inArray(mediaViews.userId, candidateIds), gte(mediaViews.lastSeenAt, since)))
      .groupBy(mediaViews.userId),
    db
      .select({ userId: auditLogs.actorUserId, n: sql<number>`count(*)::int` })
      .from(auditLogs)
      .where(and(inArray(auditLogs.actorUserId, candidateIds), eq(auditLogs.action, MEDIA_TAKEOVER_ACTION), gte(auditLogs.createdAt, since)))
      .groupBy(auditLogs.actorUserId)
  ])
  const netOf = new Map(nets.map((n) => [n.userId, n]))
  const kicksOf = new Map(kicks.map((k) => [k.userId, k.n]))

  const rows: WatchRiskRow[] = []
  for (const a of accounts) {
    const list = fresh.get(a.id)
    if (!list) continue
    const lessons = list.map((p) => ({ title: p.title, firstAt: new Date(p.firstAt), lastAt: new Date(p.lastAt), seconds: p.seconds })).sort((x, y) => x.firstAt.getTime() - y.firstAt.getTime())
    const firstAt = lessons[0]!.firstAt
    const lastAt = new Date(Math.max(...lessons.map((l) => l.lastAt.getTime())))
    const metrics: WatchRiskMetrics = {
      newLessons: lessons.length,
      seconds: lessons.reduce((n, l) => n + l.seconds, 0),
      skimmed: lessons.filter((l) => l.seconds < SKIM_SECONDS).length,
      spanHours: (lastAt.getTime() - firstAt.getTime()) / 3_600_000,
      distinctIps: netOf.get(a.id)?.ips ?? 0,
      devices: netOf.get(a.id)?.devices ?? 0,
      accountAgeHours: (lastAt.getTime() - new Date(a.createdAt).getTime()) / 3_600_000,
      ...lessonPatterns(lessons),
      takeovers: kicksOf.get(a.id) ?? 0
    }
    const scored = scoreWatchRisk(metrics, windowHours, lessonLimit)
    if (!scored.level) continue
    rows.push({
      ...metrics,
      ...scored,
      level: scored.level,
      userId: a.id,
      code: a.id.slice(0, 8),
      fullName: a.fullName ?? '',
      email: a.email,
      phone: a.phone ?? null,
      status: a.status,
      createdAt: new Date(a.createdAt),
      firstAt,
      lastAt,
      lessons: lessons.slice(0, MAX_LESSONS_SHOWN).map((l) => ({ title: l.title, firstAt: l.firstAt, seconds: l.seconds }))
    })
  }
  const order = (k: WatchRiskKind) => WATCH_RISK_KINDS.indexOf(k)
  rows.sort((x, y) => order(x.kind) - order(y.kind) || y.score - x.score || y.newLessons - x.newLessons || y.lastAt.getTime() - x.lastAt.getTime())
  const byKind = zeroKinds()
  for (const r of rows) byKind[r.kind]++
  return {
    windowHours,
    lessonLimit,
    since,
    rows: rows.slice(0, MAX_ROWS),
    high: rows.filter((r) => r.level === 'HIGH').length,
    medium: rows.filter((r) => r.level === 'MEDIUM').length,
    byKind,
    truncated: rows.length > MAX_ROWS
  }
}

/** عدّاد التنبيه في الرئيسية وصفحة الأمان (بالإعدادات الافتراضية: 24 ساعة، 6 دروس) */
export async function watchRiskCounts(db: Db, actor: Actor, now?: Date): Promise<{ high: number; medium: number; byKind: Record<WatchRiskKind, number> }> {
  const r = await listWatchRisk(db, actor, { now })
  return { high: r.high, medium: r.medium, byKind: r.byKind }
}
