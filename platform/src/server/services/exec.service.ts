/**
 * «المدير التنفيذي» (قرار المالك 17 ديسمبر 2026): يرى تشغيل المنصة كله ما عدا المداخيل.
 *
 * قاعدة هذا الملف: لا مجموع مالي أبدًا — لا sum ولا متوسّط ولا «اليوم/الشهر بالدينار».
 * الأعداد (كم طلبًا، كم عملية) مسموحة، ومبلغ العملية الواحدة مسموح (يحتاجه ليجيب التلميذ «دفعتُ ولم تُفعَّل»).
 * صفحات المداخيل والفواتير ونصيب الأساتذة والإعدادات تبقى SUPER_ADMIN في خدماتها؛ هذا الدور لا يدخل /admin أصلًا.
 */
import { and, desc, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm'
import type { Db } from '@/server/db/connect'
import { auditLogs, callEvents, ccAttempts, ccInbound, ccTasks, courseEnrollments, courses, onlinePayments, orders, profiles, students, supportTickets, users, userEmailText } from '@/server/db/schema'
import { scopeChangeRequests } from '@/server/db/schema/scope-requests'
import { dzStartOfDay } from '@/lib/call-center'
import { assertRole, type Actor } from '@/server/lib/actor'
import { AppError, assertUuid } from '@/server/lib/errors'
import { inConfirmQueue } from './confirm-reservations.service'

const EXEC = ['SUPER_ADMIN', 'EXECUTIVE'] as const

/* ───────────── الرئيسية: أعداد فقط ───────────── */

export interface ExecOverview {
  queue: number
  callLater: number
  inboundNew: number
  needsHuman: number
  ticketsOpen: number
  scopePending: number
  studentsTotal: number
  studentsToday: number
  ordersToday: number
  payments: { paidToday: number; failedToday: number; pending: number; mismatch: number }
}

const n = (v: unknown) => Number(v ?? 0)

export async function execOverview(db: Db, actor: Actor, now: Date = new Date()): Promise<ExecOverview> {
  assertRole(actor, ...EXEC)
  const start = dzStartOfDay(now)
  const [[q], [inb], [human], [tickets], [scope], [st], [ord], [pay]] = await Promise.all([
    db.select({ queue: sql<number>`count(*)::int`, later: sql<number>`count(*) filter (where ${orders.status} = 'CALL_LATER')::int` }).from(orders).where(inConfirmQueue()),
    db.select({ n: sql<number>`count(*)::int` }).from(ccInbound).where(eq(ccInbound.status, 'NEW')),
    db.select({ n: sql<number>`count(*)::int` }).from(ccTasks).where(and(eq(ccTasks.needsHuman, true), isNull(ccTasks.handledAt))),
    // الشكوى عن أستاذ لا تُعدّ له (لا يراها)
    db.select({ n: sql<number>`count(*)::int` }).from(supportTickets).where(and(inArray(supportTickets.status, ['OPEN', 'IN_PROGRESS']), actor.role === 'SUPER_ADMIN' ? undefined : eq(supportTickets.isSensitive, false))),
    db.select({ n: sql<number>`count(*)::int` }).from(scopeChangeRequests).where(eq(scopeChangeRequests.status, 'PENDING')),
    db.select({ total: sql<number>`count(*)::int`, today: sql<number>`count(*) filter (where ${users.createdAt} >= ${start})::int` }).from(students).innerJoin(users, eq(users.id, students.userId)).where(isNull(users.deletedAt)),
    db.select({ n: sql<number>`count(*)::int` }).from(orders).where(gte(orders.createdAt, start)),
    db
      .select({
        paidToday: sql<number>`count(*) filter (where ${onlinePayments.status} = 'PAID' and ${onlinePayments.paidAt} >= ${start})::int`,
        failedToday: sql<number>`count(*) filter (where ${onlinePayments.status} in ('FAILED', 'EXPIRED') and ${onlinePayments.updatedAt} >= ${start})::int`,
        pending: sql<number>`count(*) filter (where ${onlinePayments.status} = 'PENDING')::int`,
        mismatch: sql<number>`count(*) filter (where ${onlinePayments.status} = 'MISMATCH')::int`
      })
      .from(onlinePayments)
  ])
  return {
    queue: n(q?.queue),
    callLater: n(q?.later),
    inboundNew: n(inb?.n),
    needsHuman: n(human?.n),
    ticketsOpen: n(tickets?.n),
    scopePending: n(scope?.n),
    studentsTotal: n(st?.total),
    studentsToday: n(st?.today),
    ordersToday: n(ord?.n),
    payments: { paidToday: n(pay?.paidToday), failedToday: n(pay?.failedToday), pending: n(pay?.pending), mismatch: n(pay?.mismatch) }
  }
}

/* ───────────── الدفع الإلكتروني: عملية عملية، بلا مجموع ───────────── */

export const PAYMENT_STATUS_AR: Record<string, string> = { PENDING: 'معلّقة', PAID: 'ناجحة', FAILED: 'فشلت', EXPIRED: 'انتهت مهلتها', MISMATCH: 'مبلغ مختلف (للمراجعة)' }
export const EXEC_PAYMENT_STATUSES = ['PENDING', 'PAID', 'FAILED', 'EXPIRED', 'MISMATCH'] as const

export interface ExecPaymentRow {
  id: string
  createdAt: Date
  paidAt: Date | null
  status: string
  amountDzd: number
  provider: string
  gatewayRef: string | null
  gatewayStatus: string | null
  orderId: string
  orderNumber: string
  orderStatus: string
  customerName: string
  phone: string
  userId: string
}

export async function listOnlinePayments(db: Db, actor: Actor, f: { status?: string | null; q?: string | null } = {}): Promise<ExecPaymentRow[]> {
  assertRole(actor, ...EXEC)
  const conds = []
  if (f.status && (EXEC_PAYMENT_STATUSES as readonly string[]).includes(f.status)) conds.push(eq(onlinePayments.status, f.status))
  const q = f.q?.trim().replace(/[%_\\]/g, '') ?? ''
  if (q.length >= 3) {
    const digits = q.replace(/[\s\-().]/g, '').replace(/^\+?213/, '0')
    conds.push(or(eq(orders.phone, digits), sql`${orders.number} ilike ${'%' + q + '%'}`, sql`${onlinePayments.gatewayRef} ilike ${'%' + q + '%'}`, sql`${orders.customerName} ilike ${'%' + q + '%'}`))
  }
  return db
    .select({
      id: onlinePayments.id,
      createdAt: onlinePayments.createdAt,
      paidAt: onlinePayments.paidAt,
      status: onlinePayments.status,
      amountDzd: onlinePayments.amountDzd,
      provider: onlinePayments.provider,
      gatewayRef: onlinePayments.gatewayRef,
      gatewayStatus: onlinePayments.gatewayStatus,
      orderId: orders.id,
      orderNumber: orders.number,
      orderStatus: orders.status,
      customerName: orders.customerName,
      phone: orders.phone,
      userId: orders.userId
    })
    .from(onlinePayments)
    .innerJoin(orders, eq(orders.id, onlinePayments.orderId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(onlinePayments.createdAt))
    .limit(150)
}

/** إجراءات الموظفين على الطلب التي تُعرض في ملف التلميذ */
const STAFF_ORDER_ACTIONS = ['store.order_status', 'store.order_stream', 'store.order_amount', 'store.order_customer', 'store.customer_ban', 'course.activation_code_sent'] as const
export const STAFF_ACTION_AR: Record<string, string> = { 'store.order_status': 'غيّر الحالة', 'store.order_stream': 'غيّر الشعبة', 'store.order_amount': 'عدّل المبلغ', 'store.order_customer': 'عدّل معلومات الزبون', 'store.customer_ban': 'حظر الزبون', 'course.activation_code_sent': 'أرسل كود التفعيل' }

/* ───────────── ملف التلميذ: حسابه، دوراته، طلباته، وكل اتصال به ───────────── */

export interface ExecStudentFile {
  userId: string
  role: string
  status: string
  fullName: string
  email: string
  phone: string | null
  guardianPhone: string | null
  createdAt: Date
  lastLoginAt: Date | null
  studentId: string | null
  courses: { id: string; title: string; status: string; source: string; activatedAt: Date; expiresAt: Date | null }[]
  orders: { id: string; number: string; status: string; paymentMethod: string; totalDzd: number; itemsText: string; confirmAttempts: number; lastCallAt: Date | null; createdAt: Date }[]
  /** مكالمات الآلة ورسائلها: كل محاولة على حدة */
  machine: { id: string; at: Date; kind: string; rule: string; phone: string; simSlot: number | null; outcome: string | null; digit: string | null; durationSec: number | null }[]
  /** نتائج المكالمات اليدوية لموظفي التأكيد (call_events) */
  manual: { id: string; at: Date; phone: string; result: string; channel: string; orderNumber: string | null; text: string | null }[]
  /** ما فعله الموظفون في طلباته (من سجلّ التدقيق): من، متى، وإلى أي حالة — «لا يردّ» مرّة بمرّة */
  staff: { id: string; at: Date; who: string; action: string; orderId: string | null; status: string | null; reason: string | null }[]
  /** ما اتصل به التلميذ أو وليّه (المكالمات الواردة) */
  inbound: { id: string; at: Date; phone: string; choice: string | null; hasRecording: boolean; status: string; handledNote: string | null }[]
}

export async function execStudentFile(db: Db, actor: Actor, userId: string): Promise<ExecStudentFile> {
  assertRole(actor, ...EXEC)
  assertUuid(userId, 'NOT_FOUND')
  const [u] = await db
    .select({ userId: users.id, role: users.role, status: users.status, email: userEmailText, createdAt: users.createdAt, lastLoginAt: users.lastLoginAt, fullName: profiles.fullName, phone: profiles.phone, studentId: students.id, guardianPhone: students.guardianPhone })
    .from(users)
    .leftJoin(profiles, eq(profiles.userId, users.id))
    .leftJoin(students, eq(students.userId, users.id))
    .where(and(eq(users.id, userId), isNull(users.deletedAt)))
    .limit(1)
  // ملفات التلاميذ وأوليائهم وزبائن المتجر فقط، لا الموظفين ولا الأساتذة
  if (!u || !['STUDENT', 'PARENT', 'PUBLIC'].includes(u.role)) throw new AppError('NOT_FOUND')

  const [enr, ords] = await Promise.all([
    u.studentId
      ? db
          .select({ id: courseEnrollments.id, title: courses.title, status: courseEnrollments.status, source: courseEnrollments.source, activatedAt: courseEnrollments.activatedAt, expiresAt: courseEnrollments.expiresAt })
          .from(courseEnrollments)
          .innerJoin(courses, eq(courses.id, courseEnrollments.courseId))
          .where(eq(courseEnrollments.studentId, u.studentId))
          .orderBy(desc(courseEnrollments.activatedAt))
      : Promise.resolve([]),
    db
      .select({
        id: orders.id,
        number: orders.number,
        status: orders.status,
        paymentMethod: orders.paymentMethod,
        totalDzd: orders.totalDzd,
        confirmAttempts: orders.confirmAttempts,
        lastCallAt: orders.lastCallAt,
        createdAt: orders.createdAt,
        phone: orders.phone,
        itemsText: sql<string>`(select coalesce(string_agg(i.title, ' + ' order by i.created_at), '') from order_items i where i.order_id = orders.id)`
      })
      .from(orders)
      .where(eq(orders.userId, u.userId))
      .orderBy(desc(orders.createdAt))
      .limit(50)
  ])

  const phones = [...new Set([u.phone, u.guardianPhone, ...ords.map((o) => o.phone)].filter((p): p is string => Boolean(p)))]
  const orderIds = ords.map((o) => o.id)
  const byPhoneOrOrder = (phoneCol: typeof ccTasks.phone | typeof callEvents.phone | typeof ccInbound.phone, orderCol: typeof ccTasks.orderId | typeof callEvents.orderId | typeof ccInbound.orderId) => {
    const c = [phones.length ? inArray(phoneCol, phones) : null, orderIds.length ? inArray(orderCol, orderIds) : null].filter((x) => x !== null)
    return c.length ? or(...c) : sql`false`
  }

  const [machine, manual, inbound, staff] = await Promise.all([
    db
      .select({ id: ccAttempts.id, at: ccAttempts.createdAt, kind: ccAttempts.kind, rule: ccTasks.rule, phone: ccAttempts.phone, simSlot: ccAttempts.simSlot, outcome: ccAttempts.outcome, digit: ccAttempts.digit, durationSec: ccAttempts.durationSec })
      .from(ccAttempts)
      .innerJoin(ccTasks, eq(ccTasks.id, ccAttempts.taskId))
      .where(and(byPhoneOrOrder(ccTasks.phone, ccTasks.orderId), eq(ccTasks.simulated, false)))
      .orderBy(desc(ccAttempts.createdAt))
      .limit(100),
    db
      .select({ id: callEvents.id, at: callEvents.createdAt, phone: callEvents.phone, result: callEvents.result, channel: callEvents.channel, orderNumber: callEvents.orderNumber, text: callEvents.text })
      .from(callEvents)
      .where(byPhoneOrOrder(callEvents.phone, callEvents.orderId))
      .orderBy(desc(callEvents.createdAt))
      .limit(100),
    db
      .select({ id: ccInbound.id, at: ccInbound.createdAt, phone: ccInbound.phone, choice: ccInbound.choice, recordingKey: ccInbound.recordingKey, status: ccInbound.status, handledNote: ccInbound.handledNote })
      .from(ccInbound)
      .where(byPhoneOrOrder(ccInbound.phone, ccInbound.orderId))
      .orderBy(desc(ccInbound.createdAt))
      .limit(50),
    orderIds.length
      ? db
          .select({ id: auditLogs.id, at: auditLogs.createdAt, who: profiles.fullName, action: auditLogs.action, orderId: auditLogs.entityId, newValue: auditLogs.newValue })
          .from(auditLogs)
          .leftJoin(profiles, eq(profiles.userId, auditLogs.actorUserId))
          .where(and(eq(auditLogs.entityType, 'order'), inArray(auditLogs.entityId, orderIds), inArray(auditLogs.action, [...STAFF_ORDER_ACTIONS])))
          .orderBy(desc(auditLogs.createdAt))
          .limit(100)
      : Promise.resolve([])
  ])

  return {
    userId: u.userId,
    role: u.role,
    status: u.status,
    fullName: u.fullName ?? '—',
    email: u.email ?? '',
    phone: u.phone,
    guardianPhone: u.guardianPhone,
    createdAt: u.createdAt,
    lastLoginAt: u.lastLoginAt,
    studentId: u.studentId,
    courses: enr,
    orders: ords.map(({ phone: _p, ...o }) => o),
    machine,
    manual,
    inbound: inbound.map(({ recordingKey, ...r }) => ({ ...r, hasRecording: Boolean(recordingKey) })),
    staff: staff.map((a) => {
      const v = (a.newValue ?? {}) as Record<string, unknown>
      return { id: a.id, at: a.at, who: a.who ?? 'النظام', action: a.action, orderId: a.orderId, status: typeof v.status === 'string' ? v.status : null, reason: typeof v.reason === 'string' ? v.reason : null }
    })
  }
}

/** من رقم هاتف (طلب أو مكالمة واردة) إلى حساب صاحبه، ليفتح المدير ملفه */
export async function userIdByPhone(db: Db, actor: Actor, phone: string): Promise<string | null> {
  assertRole(actor, ...EXEC)
  const p = phone.replace(/[\s\-().]/g, '').replace(/^\+?213/, '0')
  if (!/^0[5-7]\d{8}$/.test(p)) return null
  const [byProfile] = await db.select({ id: users.id }).from(profiles).innerJoin(users, eq(users.id, profiles.userId)).where(and(eq(profiles.phone, p), inArray(users.role, ['STUDENT', 'PARENT', 'PUBLIC']), isNull(users.deletedAt))).limit(1)
  if (byProfile) return byProfile.id
  const [byOrder] = await db.select({ id: orders.userId }).from(orders).where(eq(orders.phone, p)).orderBy(desc(orders.createdAt)).limit(1)
  return byOrder?.id ?? null
}

/* ───────────── دورة واحدة: مشتركوها، للتفعيل اليدوي ───────────── */

export interface ExecCourse {
  id: string
  title: string
  status: string
  accessEndsOn: string | null
  active: number
  enrollments: { id: string; userId: string; fullName: string; phone: string | null; status: string; source: string; activatedAt: Date; expiresAt: Date | null }[]
}

export async function execCourse(db: Db, actor: Actor, id: string): Promise<ExecCourse> {
  assertRole(actor, ...EXEC)
  assertUuid(id, 'COURSE_NOT_FOUND')
  const [c] = await db.select({ id: courses.id, title: courses.title, status: courses.status, accessEndsOn: courses.accessEndsOn }).from(courses).where(and(eq(courses.id, id), isNull(courses.deletedAt))).limit(1)
  if (!c) throw new AppError('COURSE_NOT_FOUND')
  const rows = await db
    .select({ id: courseEnrollments.id, userId: users.id, fullName: profiles.fullName, phone: profiles.phone, status: courseEnrollments.status, source: courseEnrollments.source, activatedAt: courseEnrollments.activatedAt, expiresAt: courseEnrollments.expiresAt })
    .from(courseEnrollments)
    .innerJoin(students, eq(students.id, courseEnrollments.studentId))
    .innerJoin(users, eq(users.id, students.userId))
    .leftJoin(profiles, eq(profiles.userId, users.id))
    .where(eq(courseEnrollments.courseId, c.id))
    .orderBy(desc(courseEnrollments.activatedAt))
    .limit(300)
  const [cnt] = await db.select({ n: sql<number>`count(*)::int` }).from(courseEnrollments).where(and(eq(courseEnrollments.courseId, c.id), eq(courseEnrollments.status, 'ACTIVE')))
  return { ...c, active: n(cnt?.n), enrollments: rows.map((r) => ({ ...r, fullName: r.fullName ?? '—' })) }
}
