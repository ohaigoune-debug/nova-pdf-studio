/**
 * بوابة Nova Agent — قراءة فقط (13 ديسمبر 2026).
 *
 * - Nova Agent لا يمرّر معرّف تلميذ أبدًا: يمرّر مرجع المحادثة، والبوابة تجد المنحة الصالحة لها
 *   (agent_verify_tokens: GRANTED، غير منتهية) وتستنتج التلميذ منها. لا منحة ⇒ NOT_VERIFIED.
 * - الحقول المُعادة محددة ومقنّعة (الهاتف ••)، ولا كلمات سر ولا رموز ولا روابط فيديو.
 * - الكتابة الوحيدة: فتح تذكرة دعم باسم التلميذ المتحقَّق منه + إنشاء رابط التحقق.
 *   لا تفعيل، لا تمديد، لا سعر، لا إلغاء، لا استرجاع، لا حذف.
 */
import { createHash, randomBytes } from 'node:crypto'
import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm'
import type { Db } from '@/server/db/client'
import { agentRequestNonces, agentVerifyTokens, content, contentTargets, courseEnrollments, courses, deliveryEvents, deviceCompatChecks, levels, mediaViews, onlinePayments, orders, profiles, quizAttempts, quizzes, sessions, streams, students, supportTickets, users } from '@/server/db/schema'
import type { Actor } from '@/server/lib/actor'
import { AppError } from '@/server/lib/errors'
import { listCourseCatalog } from './academy-catalog.service'
import { openTicket } from './support.service'

export const VERIFY_LINK_TTL_MS = 15 * 60_000
export const GRANT_TTL_MS = 30 * 60_000
const sha = (s: string) => createHash('sha256').update(s).digest('hex')

export type AgentChannel = 'facebook' | 'instagram' | 'platform'

export function maskPhone(phone: string | null | undefined): string | null {
  if (!phone) return null
  const d = phone.replace(/\D/g, '').replace(/^213/, '0')
  const local = d.startsWith('0') ? d : `0${d}`
  return local.length === 10 ? `${local.slice(0, 2)}${'•'.repeat(5)}${local.slice(7)}` : null
}

/** منع إعادة الطلب الموقّع نفسه (nonce مرة واحدة خلال 10 دقائق) */
export async function consumeNonce(db: Db, nonce: string, now = new Date()): Promise<boolean> {
  await db.delete(agentRequestNonces).where(lt(agentRequestNonces.seenAt, new Date(now.getTime() - 10 * 60_000)))
  const r = await db.insert(agentRequestNonces).values({ nonce, seenAt: now }).onConflictDoNothing().returning({ nonce: agentRequestNonces.nonce })
  return r.length === 1
}

// ───────────── التحقق من الهوية ─────────────

export async function createVerifyLink(db: Db, input: { conversationRef: string; channel: AgentChannel; baseUrl: string }, now = new Date()) {
  if (!/^[\w:.-]{3,200}$/.test(input.conversationRef)) throw new AppError('VALIDATION', { field: 'conversationRef' })
  const token = randomBytes(32).toString('base64url')
  const expiresAt = new Date(now.getTime() + VERIFY_LINK_TTL_MS)
  await db.insert(agentVerifyTokens).values({ tokenHash: sha(token), conversationRef: input.conversationRef, channel: input.channel, expiresAt })
  return { verifyUrl: `${input.baseUrl.replace(/\/+$/, '')}/agent-verify/${token}`, expiresAt: expiresAt.toISOString() }
}

/** للصفحة: هل الرابط صالح؟ (لا يكشف المحادثة) */
export async function peekVerifyToken(db: Db, token: string, now = new Date()) {
  const [row] = await db.select().from(agentVerifyTokens).where(eq(agentVerifyTokens.tokenHash, sha(token))).limit(1)
  if (!row) return { valid: false as const, reason: 'NOT_FOUND' as const }
  if (row.status !== 'PENDING') return { valid: false as const, reason: 'USED' as const }
  if (row.expiresAt.getTime() <= now.getTime()) return { valid: false as const, reason: 'EXPIRED' as const }
  return { valid: true as const, channel: row.channel as AgentChannel }
}

/** التلميذ المسجّل الدخول يؤكد ربط المحادثة بحسابه. التلميذ وحده (لا ولي ولا موظف). */
export async function confirmVerifyToken(db: Db, actor: Actor, token: string, now = new Date()) {
  if (actor.role !== 'STUDENT' || !actor.studentId) throw new AppError('FORBIDDEN')
  const grantExpiresAt = new Date(now.getTime() + GRANT_TTL_MS)
  const r = await db
    .update(agentVerifyTokens)
    .set({ status: 'GRANTED', studentId: actor.studentId, grantedAt: now, grantExpiresAt })
    .where(and(eq(agentVerifyTokens.tokenHash, sha(token)), eq(agentVerifyTokens.status, 'PENDING'), gt(agentVerifyTokens.expiresAt, now)))
    .returning({ conversationRef: agentVerifyTokens.conversationRef })
  if (!r.length) throw new AppError('NOT_FOUND')
  // منحة واحدة فعّالة لكل محادثة: أي منحة سابقة لها تُسحب
  await db
    .update(agentVerifyTokens)
    .set({ status: 'REVOKED' })
    .where(and(eq(agentVerifyTokens.conversationRef, r[0]!.conversationRef), eq(agentVerifyTokens.status, 'GRANTED'), sql`${agentVerifyTokens.tokenHash} <> ${sha(token)}`))
  return { grantExpiresAt }
}

export async function revokeGrants(db: Db, conversationRef: string) {
  await db.update(agentVerifyTokens).set({ status: 'REVOKED' }).where(and(eq(agentVerifyTokens.conversationRef, conversationRef), eq(agentVerifyTokens.status, 'GRANTED')))
}

export async function grantFor(db: Db, conversationRef: string, now = new Date()): Promise<{ studentId: string; expiresAt: Date } | null> {
  const [g] = await db
    .select({ studentId: agentVerifyTokens.studentId, expiresAt: agentVerifyTokens.grantExpiresAt })
    .from(agentVerifyTokens)
    .where(and(eq(agentVerifyTokens.conversationRef, conversationRef), eq(agentVerifyTokens.status, 'GRANTED'), gt(agentVerifyTokens.grantExpiresAt, now), isNotNull(agentVerifyTokens.studentId)))
    .orderBy(desc(agentVerifyTokens.grantedAt))
    .limit(1)
  return g?.studentId && g.expiresAt ? { studentId: g.studentId, expiresAt: g.expiresAt } : null
}

// ───────────── بيانات التلميذ (تتطلب المنحة) ─────────────

async function studentRow(db: Db, studentId: string) {
  const [s] = await db
    .select({ studentId: students.id, userId: users.id, status: users.status, fullName: profiles.fullName, phone: profiles.phone, phoneVerifiedAt: profiles.phoneVerifiedAt, level: levels.nameAr, stream: streams.nameAr })
    .from(students)
    .innerJoin(users, eq(users.id, students.userId))
    .leftJoin(profiles, eq(profiles.userId, users.id))
    .leftJoin(levels, eq(levels.id, students.levelId))
    .leftJoin(streams, eq(streams.id, students.streamId))
    .where(and(eq(students.id, studentId), isNull(users.deletedAt)))
    .limit(1)
  if (!s) throw new AppError('NOT_FOUND')
  return s
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null)

async function enrollments(db: Db, studentId: string, now: Date) {
  const rows = await db
    .select({ courseId: courses.id, slug: courses.slug, title: courses.title, plan: courses.plan, groupId: courses.groupId, status: courseEnrollments.status, activatedAt: courseEnrollments.activatedAt, expiresAt: courseEnrollments.expiresAt })
    .from(courseEnrollments)
    .innerJoin(courses, eq(courses.id, courseEnrollments.courseId))
    .where(eq(courseEnrollments.studentId, studentId))
    .orderBy(desc(courseEnrollments.activatedAt))
  return rows.map((r) => ({ ...r, live: r.status === 'ACTIVE' && (!r.expiresAt || r.expiresAt.getTime() > now.getTime()) }))
}

async function courseLessonIds(db: Db, groupId: string) {
  return db
    .select({ id: content.id, title: content.title, publishedAt: content.publishedAt })
    .from(content)
    .innerJoin(contentTargets, and(eq(contentTargets.contentId, content.id), eq(contentTargets.groupId, groupId)))
    .where(and(isNull(content.deletedAt), isNotNull(content.publishedAt)))
}

async function progressOf(db: Db, studentId: string, now: Date) {
  const ens = (await enrollments(db, studentId, now)).filter((e) => e.live)
  const out: { id: string; title: string; done: { id: string; title: string }[]; left: { id: string; title: string }[] }[] = []
  for (const e of ens) {
    const lessons = (await courseLessonIds(db, e.groupId)).sort((a, b) => (a.publishedAt?.getTime() ?? 0) - (b.publishedAt?.getTime() ?? 0))
    const ids = lessons.map((l) => l.id)
    const done = ids.length ? new Set((await db.select({ id: mediaViews.contentId }).from(mediaViews).where(and(eq(mediaViews.studentId, studentId), eq(mediaViews.completed, true), inArray(mediaViews.contentId, ids)))).map((r) => r.id)) : new Set<string | null>()
    out.push({ id: e.courseId, title: e.title, done: lessons.filter((l) => done.has(l.id)).map(({ id, title }) => ({ id, title })), left: lessons.filter((l) => !done.has(l.id)).map(({ id, title }) => ({ id, title })) })
  }
  return out
}

function paymentStatusOf(o: { status: string; paymentMethod: string }, online: string | null): 'PAID' | 'COD_PENDING' | 'COD_COLLECTED' | 'FAILED' | 'REFUNDED' | 'UNKNOWN' {
  if (o.paymentMethod === 'ONLINE') return online === 'PAID' ? 'PAID' : online === 'FAILED' || online === 'EXPIRED' || online === 'MISMATCH' ? 'FAILED' : 'UNKNOWN'
  if (o.paymentMethod === 'FREE') return 'PAID'
  if (o.paymentMethod === 'COD') return o.status === 'DELIVERED' ? 'COD_COLLECTED' : o.status === 'CANCELLED' || o.status === 'RETURNED' ? 'UNKNOWN' : 'COD_PENDING'
  return 'UNKNOWN'
}

const DELIVERY_AR: Record<string, string> = { PENDING: 'بانتظار التأكيد', NO_ANSWER: 'بانتظار التأكيد (لم يُرد على الاتصال)', CALL_LATER: 'بانتظار التأكيد', CONFIRMED: 'مؤكد، يُجهَّز للشحن', SHIPPED: 'عند شركة التوصيل', DELIVERED: 'سُلّم', RETURNED: 'مُرتجع', CANCELLED: 'ملغى' }

async function ordersOf(db: Db, userId: string) {
  const rows = await db
    .select({ id: orders.id, number: orders.number, status: orders.status, paymentMethod: orders.paymentMethod, trackingRef: orders.deliveryTrackingId, createdAt: orders.createdAt })
    .from(orders)
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.createdAt))
    .limit(20)
  const pays = rows.length ? await db.select({ orderId: onlinePayments.orderId, status: onlinePayments.status }).from(onlinePayments).where(inArray(onlinePayments.orderId, rows.map((r) => r.id))) : []
  return rows.map((o) => ({
    id: o.id,
    ref: o.number,
    status: o.status,
    paymentStatus: paymentStatusOf(o, pays.find((p) => p.orderId === o.id)?.status ?? null),
    deliveryStatus: DELIVERY_AR[o.status] ?? null,
    trackingRef: o.trackingRef,
    createdAt: o.createdAt.toISOString()
  }))
}

async function ownOrder(db: Db, userId: string, ref: string) {
  const o = (await ordersOf(db, userId)).find((x) => x.ref.toUpperCase() === ref.trim().toUpperCase())
  if (!o) throw new AppError('NOT_FOUND') // طلب غيره أو غير موجود: الجواب نفسه
  return o
}

function studentActor(s: { userId: string; studentId: string; fullName: string | null }): Actor {
  return { userId: s.userId, role: 'STUDENT', fullName: s.fullName ?? '', email: '', workspaceId: null, teacherId: null, studentId: s.studentId } as Actor
}

const TICKET_KIND: Record<string, 'ORDER' | 'DELIVERY' | 'ACCESS' | 'CONTENT' | 'TECHNICAL' | 'OTHER'> = { LOGIN: 'ACCESS', OTP: 'ACCESS', COURSE_MISSING: 'ACCESS', ACTIVATION: 'ACCESS', PAYMENT: 'ORDER', VIDEO: 'TECHNICAL', ANDROID: 'TECHNICAL', IOS: 'TECHNICAL', BROWSER: 'TECHNICAL', OTHER: 'OTHER' }

export const STUDENT_TOOLS = ['get_student_profile', 'get_student_subscription', 'get_student_courses', 'get_student_progress', 'get_completed_lessons', 'get_remaining_lessons', 'get_student_exam_results', 'generate_revision_plan', 'get_student_orders', 'get_order_status', 'get_payment_status', 'track_shipment', 'get_delivery_status', 'check_account_status', 'check_subscription_access', 'check_video_access', 'create_support_ticket', 'get_support_ticket_status'] as const
export const PUBLIC_TOOLS = ['list_available_courses', 'get_course_details', 'get_course_price', 'get_course_requirements', 'recommend_course', 'generate_checkout_link', 'get_current_offers'] as const

type Input = Record<string, unknown>
const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '')

export async function runStudentTool(db: Db, tool: string, studentId: string, input: Input, now = new Date()): Promise<unknown> {
  const s = await studentRow(db, studentId)
  switch (tool) {
    case 'get_student_profile':
      return { firstName: (s.fullName ?? '').trim().split(/\s+/)[0] ?? '', level: s.level, stream: s.stream, accountStatus: s.status !== 'ACTIVE' ? 'BLOCKED' : s.phoneVerifiedAt ? 'ACTIVE' : 'PENDING_OTP', phone: maskPhone(s.phone) }
    case 'get_student_subscription': {
      const ens = await enrollments(db, studentId, now)
      const live = ens.find((e) => e.live)
      const any = live ?? ens[0]
      if (!any) return { status: 'NONE', plan: null, startsAt: null, endsAt: null }
      return { status: live ? 'ACTIVE' : 'EXPIRED', plan: any.plan, startsAt: iso(any.activatedAt), endsAt: iso(any.expiresAt) }
    }
    case 'get_student_courses': {
      const prog = await progressOf(db, studentId, now)
      const ens = await enrollments(db, studentId, now)
      return { courses: ens.map((e) => { const p = prog.find((x) => x.id === e.courseId); const total = p ? p.done.length + p.left.length : 0; return { id: e.courseId, title: e.title, progressPct: total ? Math.round((100 * p!.done.length) / total) : null, activated: e.live } }) }
    }
    case 'get_student_progress': {
      const prog = await progressOf(db, studentId, now)
      const [last] = await db.select({ at: mediaViews.lastSeenAt }).from(mediaViews).where(eq(mediaViews.studentId, studentId)).orderBy(desc(mediaViews.lastSeenAt)).limit(1)
      return { courses: prog.map((p) => ({ id: p.id, title: p.title, progressPct: p.done.length + p.left.length ? Math.round((100 * p.done.length) / (p.done.length + p.left.length)) : null })), lastActivityAt: iso(last?.at) }
    }
    case 'get_completed_lessons':
      return { lessons: (await progressOf(db, studentId, now)).flatMap((p) => p.done.map((l) => ({ ...l, courseId: p.id }))) }
    case 'get_remaining_lessons':
      return { lessons: (await progressOf(db, studentId, now)).flatMap((p) => p.left.map((l) => ({ ...l, courseId: p.id }))) }
    case 'get_student_exam_results': {
      const rows = await db
        .select({ title: quizzes.title, score: quizAttempts.finalScore, auto: quizAttempts.autoScore, at: quizAttempts.submittedAt })
        .from(quizAttempts)
        .innerJoin(quizzes, eq(quizzes.id, quizAttempts.quizId))
        .where(and(eq(quizAttempts.studentId, studentId), isNotNull(quizAttempts.submittedAt)))
        .orderBy(desc(quizAttempts.submittedAt))
        .limit(20)
      const results = rows.map((r) => ({ title: r.title, score: Number(r.score ?? r.auto ?? 0), outOf: 20, at: r.at!.toISOString() }))
      return { results, weakTopics: results.filter((r) => r.score < 10).map((r) => r.title).slice(0, 5) }
    }
    case 'generate_revision_plan': {
      const horizon = input.horizon === 'day' ? 'day' : 'week'
      const minutes = Math.min(300, Math.max(15, Number(input.minutesPerDay) || 60))
      const left = (await progressOf(db, studentId, now)).flatMap((p) => p.left)
      const days = horizon === 'day' ? ['اليوم'] : ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة']
      const perDay = Math.max(1, Math.floor(minutes / 45))
      const items = days.flatMap((day, i): { day: string; lessonId: string | null; task: string; minutes: number }[] => {
        const chunk = left.slice(i * perDay, (i + 1) * perDay)
        return chunk.length ? chunk.map((l) => ({ day, lessonId: l.id, task: `مشاهدة «${l.title}» ثم تلخيصه في ورقة`, minutes: Math.floor(minutes / chunk.length) })) : [{ day, lessonId: null, task: 'مراجعة ما سبق وحلّ تمرين من مواضيع البكالوريا', minutes }]
      })
      return { items }
    }
    case 'get_student_orders':
      return { orders: await ordersOf(db, s.userId) }
    case 'get_order_status':
      return ownOrder(db, s.userId, str(input.orderRef, 40))
    case 'get_payment_status':
      return { paymentStatus: (await ownOrder(db, s.userId, str(input.orderRef, 40))).paymentStatus }
    case 'get_delivery_status':
      return { deliveryStatus: (await ownOrder(db, s.userId, str(input.orderRef, 40))).deliveryStatus }
    case 'track_shipment': {
      const o = await ownOrder(db, s.userId, str(input.orderRef, 40))
      const ev = await db.select({ status: deliveryEvents.status, at: deliveryEvents.receivedAt }).from(deliveryEvents).where(eq(deliveryEvents.orderId, o.id)).orderBy(desc(deliveryEvents.receivedAt)).limit(10)
      return { events: ev.map((e) => ({ status: e.status, at: e.at.toISOString() })) }
    }
    case 'check_account_status': {
      const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(sessions).where(and(eq(sessions.userId, s.userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, now)))
      return { blocked: s.status !== 'ACTIVE', phoneVerified: Boolean(s.phoneVerifiedAt), activeSessions: Number(n) }
    }
    case 'check_subscription_access': {
      const slug = str(input.courseSlug, 120)
      const e = (await enrollments(db, studentId, now)).find((x) => x.slug === slug)
      const reason = !e ? 'لا اشتراك في هذه الدورة على هذا الحساب' : e.live ? 'الاشتراك مفعّل' : e.status === 'REVOKED' ? 'الاشتراك موقوف — يحتاج مراجعة الإدارة' : 'انتهت مدة الاشتراك'
      return { allowed: Boolean(e?.live), reason }
    }
    case 'check_video_access': {
      const [c] = await db.select({ passed: deviceCompatChecks.passed, ua: deviceCompatChecks.userAgent }).from(deviceCompatChecks).where(eq(deviceCompatChecks.userId, s.userId)).orderBy(desc(deviceCompatChecks.createdAt)).limit(1)
      return { lastCompatResult: c ? (c.passed ? 'PASS' : 'FAIL') : 'NONE', device: c ? c.ua.slice(0, 80) : null, singleDeviceLock: true }
    }
    case 'get_support_ticket_status': {
      const rows = await db.select({ id: supportTickets.id, status: supportTickets.status, kind: supportTickets.kind, subject: supportTickets.subject, lastMessageAt: supportTickets.lastMessageAt }).from(supportTickets).where(eq(supportTickets.userId, s.userId)).orderBy(desc(supportTickets.lastMessageAt)).limit(10)
      return { tickets: rows.map((t) => ({ ...t, lastMessageAt: t.lastMessageAt.toISOString() })) }
    }
    case 'create_support_ticket': {
      const kind = TICKET_KIND[str(input.kind, 20)] ?? 'OTHER'
      const steps = Array.isArray(input.diagnosticSteps) ? (input.diagnosticSteps as unknown[]).map((x) => `- ${str(x)}`).join('\n') : ''
      const body = [`(فُتحت بواسطة Nova Agent — الأولوية: ${str(input.priority, 10) || 'NORMAL'})`, str(input.description, 2000), input.device ? `الجهاز: ${str(input.device, 80)}` : '', steps ? `خطوات التشخيص المنفذة:\n${steps}` : '', input.conversationSummary ? `ملخص المحادثة: ${str(input.conversationSummary, 2000)}` : ''].filter(Boolean).join('\n\n')
      const t = await openTicket(db, studentActor(s), { kind, subject: str(input.description, 80) || 'طلب دعم', body })
      return { ticketId: t.id }
    }
  }
  throw new AppError('NOT_FOUND')
}

// ───────────── أدوات عامة (كتالوج حي، بلا بيانات شخصية) ─────────────

export async function runPublicTool(db: Db, tool: string, input: Input, baseUrl: string): Promise<unknown> {
  const catalog = await listCourseCatalog(db, null)
  const bySlug = (slug: unknown) => {
    const c = catalog.find((x) => x.slug === str(slug, 120))
    if (!c) throw new AppError('NOT_FOUND')
    return c
  }
  const offersOf = (c: (typeof catalog)[number]) => [
    ...(c.priceDzd > 0 ? [{ productId: `${c.slug}:${c.bookOffer ? 'book' : 'main'}`, label: c.bookOffer ? `${c.title} — مع الكتاب` : c.title, amountDzd: c.priceDzd, includesBook: c.bookOffer, source: 'live' as const }] : []),
    ...(c.digitalPriceDzd != null ? [{ productId: `${c.slug}:digital`, label: `${c.title} — النسخة الرقمية`, amountDzd: c.digitalPriceDzd, includesBook: false, source: 'live' as const }] : [])
  ]
  switch (tool) {
    case 'list_available_courses': {
      const stream = str(input.stream, 40)
      return { courses: catalog.filter((c) => !stream || c.streamNames.some((n) => n.includes(stream))).map((c) => ({ slug: c.slug, title: c.title, streams: c.streamNames })) }
    }
    case 'get_course_details': {
      const c = bySlug(input.slug)
      return { slug: c.slug, title: c.title, summary: (c.description ?? '').slice(0, 600), offers: offersOf(c) }
    }
    case 'get_course_price':
      return { offers: offersOf(bySlug(input.slug)) }
    case 'get_current_offers':
      return { offers: catalog.flatMap((c) => offersOf(c).map((o) => ({ ...o, validUntil: null }))) }
    case 'get_course_requirements': {
      const c = bySlug(input.slug)
      return { streams: c.streamNames, deviceCheckRequired: true, notes: ['اختبار توافق الجهاز إلزامي قبل الدفع لدورات الفيديو', 'المشاهدة على جهاز واحد لكل حساب'] }
    }
    case 'recommend_course': {
      const stream = str(input.stream, 40)
      const c = catalog.find((x) => x.streamNames.some((n) => stream && n.includes(stream))) ?? null
      return { slug: c?.slug ?? null, reason: c ? `دورة منشورة لشعبة ${stream}` : 'لا توجد دورة منشورة لهذه الشعبة حاليًا' }
    }
    case 'generate_checkout_link': {
      const c = bySlug(input.slug)
      return { url: `${baseUrl.replace(/\/+$/, '')}${c.href.startsWith('/') ? c.href : `/${c.href}`}` }
    }
  }
  throw new AppError('NOT_FOUND')
}
