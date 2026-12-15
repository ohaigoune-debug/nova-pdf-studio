/**
 * ربط حساب التلميذ ببوت تليغرام لمنصة مدرسة (15 ديسمبر 2026).
 *
 * 1) الزر: «اربط تليغرام» في حساب التلميذ ⇒ رمز عشوائي لمرة واحدة صالح 15 دقيقة (يُحفظ مختومًا sha256)
 *    ⇒ t.me/<البوت>?start=<الرمز> ⇒ Nova Agent يطالب بالرمز عبر البوابة الموقّعة ⇒ ربط.
 * 2) الهاتف: يشارك التلميذ رقمه في تليغرام (زر request_contact، والبوت يتأكد أنه رقمه هو)
 *    ⇒ يُطابق بآخر 9 أرقام من هاتفه في المنصة. لا تطابق أو أكثر من حساب ⇒ لا ربط.
 *
 * حساب تليغرام واحد لكل حساب منصة، والعكس: ربط جديد يحلّ محل القديم.
 * لا يُعاد للبوت إلا الاسم الأول وعناوين الدورات المفعّلة (لا هاتف ولا معرّفات).
 */
import { createHash, randomBytes } from 'node:crypto'
import { and, count, eq, gt, isNull, or, sql } from 'drizzle-orm'
import type { Db } from '@/server/db/client'
import { courseEnrollments, courses, profiles, students, telegramLinkCodes, telegramLinks, users } from '@/server/db/schema'
import type { Actor } from '@/server/lib/actor'
import { AppError } from '@/server/lib/errors'

export const TELEGRAM_CODE_TTL_MS = 15 * 60_000
const sha = (s: string) => createHash('sha256').update(s).digest('hex')

/** اسم البوت من البيئة (دون @). غيابه ⇒ الميزة مخفية في المنصة. */
export function telegramBotUsername(): string | null {
  const u = (process.env.TELEGRAM_BOT_USERNAME ?? '').replace(/^@/, '').trim()
  return /^[A-Za-z0-9_]{5,32}$/.test(u) ? u : null
}

/** آخر 9 أرقام من رقم جزائري بأي صيغة (+213 / 00213 / 0…) */
export function phoneKey(phone: string | null | undefined): string | null {
  const d = (phone ?? '').replace(/\D/g, '')
  return d.length >= 9 ? d.slice(-9) : null
}

export async function telegramLinkOf(db: Db, userId: string) {
  const [l] = await db.select({ linkedAt: telegramLinks.linkedAt }).from(telegramLinks).where(eq(telegramLinks.userId, userId)).limit(1)
  return l ? { linked: true as const, linkedAt: l.linkedAt } : { linked: false as const }
}

/** الزر: رمز جديد لمرة واحدة ⇒ رابط البوت */
export async function createTelegramLink(db: Db, actor: Actor, now = new Date()) {
  if (actor.role !== 'STUDENT') throw new AppError('FORBIDDEN')
  const bot = telegramBotUsername()
  if (!bot) throw new AppError('NOT_FOUND')
  const code = randomBytes(18).toString('base64url') // 24 حرفًا، ضمن حدود start في تليغرام (64)
  await db.insert(telegramLinkCodes).values({ codeHash: sha(code), userId: actor.userId, expiresAt: new Date(now.getTime() + TELEGRAM_CODE_TTL_MS) })
  return { url: `https://t.me/${bot}?start=${code}` }
}

type TgIdentity = { tgUserId: string; chatId: string }

function checkIdentity(i: TgIdentity) {
  if (!/^\d{1,20}$/.test(i.tgUserId) || !/^-?\d{1,20}$/.test(i.chatId)) throw new AppError('VALIDATION', { field: 'tgUserId' })
}

async function link(db: Db, userId: string, i: TgIdentity, method: 'button' | 'phone', now: Date) {
  // حساب تليغرام هذا كان مربوطًا بحساب آخر؟ يُفكّ أولًا (آخر ربط هو المعتمد)
  await db.delete(telegramLinks).where(and(eq(telegramLinks.tgUserId, i.tgUserId), sql`${telegramLinks.userId} <> ${userId}`))
  await db
    .insert(telegramLinks)
    .values({ userId, tgUserId: i.tgUserId, chatId: i.chatId, method, linkedAt: now })
    .onConflictDoUpdate({ target: telegramLinks.userId, set: { tgUserId: i.tgUserId, chatId: i.chatId, method, linkedAt: now } })
  return summaryOf(db, userId, now)
}

/** ما يقوله البوت للتلميذ بعد الربط: اسمه الأول ودوراته المفعّلة */
async function summaryOf(db: Db, userId: string, now: Date) {
  const [p] = await db.select({ fullName: profiles.fullName }).from(profiles).where(eq(profiles.userId, userId)).limit(1)
  const rows = await db
    .select({ title: courses.title })
    .from(courseEnrollments)
    .innerJoin(students, eq(students.id, courseEnrollments.studentId))
    .innerJoin(courses, eq(courses.id, courseEnrollments.courseId))
    .where(and(eq(students.userId, userId), eq(courseEnrollments.status, 'ACTIVE'), or(isNull(courseEnrollments.expiresAt), gt(courseEnrollments.expiresAt, now))))
  return { firstName: (p?.fullName ?? '').trim().split(/\s+/)[0] ?? '', courses: [...new Set(rows.map((r) => r.title))] }
}

/** Nova Agent: /start <الرمز> */
export async function claimTelegramCode(db: Db, input: TgIdentity & { code: string }, now = new Date()) {
  checkIdentity(input)
  if (!/^[\w-]{10,64}$/.test(input.code)) throw new AppError('NOT_FOUND')
  const r = await db
    .update(telegramLinkCodes)
    .set({ usedAt: now })
    .where(and(eq(telegramLinkCodes.codeHash, sha(input.code)), isNull(telegramLinkCodes.usedAt), gt(telegramLinkCodes.expiresAt, now)))
    .returning({ userId: telegramLinkCodes.userId })
  if (!r.length) throw new AppError('NOT_FOUND')
  return link(db, r[0]!.userId, input, 'button', now)
}

/** Nova Agent: التلميذ شارك رقمه في تليغرام (والبوت تأكد أنه رقمه هو) */
export async function claimTelegramPhone(db: Db, input: TgIdentity & { phone: string }, now = new Date()) {
  checkIdentity(input)
  const key = phoneKey(input.phone)
  if (!key) throw new AppError('NOT_FOUND')
  const matches = await db
    .select({ userId: users.id })
    .from(profiles)
    .innerJoin(users, eq(users.id, profiles.userId))
    .where(and(eq(users.role, 'STUDENT'), isNull(users.deletedAt), sql`right(regexp_replace(coalesce(${profiles.phone}, ''), '[^0-9]', '', 'g'), 9) = ${key}`))
    .limit(2)
  if (matches.length !== 1) throw new AppError(matches.length ? 'PHONE_TAKEN' : 'NOT_FOUND')
  return link(db, matches[0]!.userId, input, 'phone', now)
}

/** Nova Agent: التلميذ حظر البوت أو كتب /stop */
export async function unlinkTelegram(db: Db, tgUserId: string) {
  if (!/^\d{1,20}$/.test(tgUserId)) throw new AppError('VALIDATION', { field: 'tgUserId' })
  const r = await db.delete(telegramLinks).where(eq(telegramLinks.tgUserId, tgUserId)).returning({ userId: telegramLinks.userId })
  return { unlinked: r.length > 0 }
}

/** Nova Agent: مستلمو رسالة جماعية. active = من له دورة مفعّلة الآن فقط */
export async function telegramRecipients(db: Db, audience: 'all' | 'active', now = new Date()) {
  const base = db.selectDistinct({ chatId: telegramLinks.chatId }).from(telegramLinks)
  const rows =
    audience === 'active'
      ? await base
          .innerJoin(students, eq(students.userId, telegramLinks.userId))
          .innerJoin(courseEnrollments, eq(courseEnrollments.studentId, students.id))
          .where(and(eq(courseEnrollments.status, 'ACTIVE'), or(isNull(courseEnrollments.expiresAt), gt(courseEnrollments.expiresAt, now))))
      : await base
  return { chatIds: rows.map((r) => r.chatId) }
}

export async function telegramStats(db: Db, now = new Date()) {
  const [linked] = await db.select({ n: count() }).from(telegramLinks)
  const active = (await telegramRecipients(db, 'active', now)).chatIds.length
  const [studentsN] = await db.select({ n: count() }).from(users).where(and(eq(users.role, 'STUDENT'), isNull(users.deletedAt)))
  return { linked: linked?.n ?? 0, linkedActive: active, students: studentsN?.n ?? 0, botUsername: telegramBotUsername() }
}
