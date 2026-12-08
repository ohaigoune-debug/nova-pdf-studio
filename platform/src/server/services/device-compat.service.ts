import { createHash } from 'node:crypto'
import { and, desc, eq, gt, inArray, isNull, isNotNull } from 'drizzle-orm'
import { BUNNY_EMBED_TTL_SECONDS } from '@/lib/media-embed'
import type { Db } from '@/server/db/connect'
import { content, deviceCompatChecks, profiles } from '@/server/db/schema'
import type { Actor } from '@/server/lib/actor'
import { getBunnyCredentials, isBunnyVideoId, signedEmbedUrl } from '@/server/lib/bunny'
import { AppError } from '@/server/lib/errors'

/**
 * فحص توافق الجهاز قبل الدفع (قرار المالك 8 ديسمبر 2026).
 * الفيديو التجريبي هو المحتوى المنشور المسمّى «فيديو تجريبي» وعليه فيديو Bunny؛ لا إعداد إضافي.
 * فحص ناجح واحد يكفي لنفس الجهاز (بصمة User-Agent) مدة COMPAT_VALID_DAYS يومًا.
 */
export const COMPAT_TITLE = 'فيديو تجريبي'
export const COMPAT_VALID_DAYS = 90
/** أقل مدة تشغيل فعلية (ثوانٍ) نعدّها دليلًا على أن المشغّل اشتغل */
export const COMPAT_MIN_PLAY_SECONDS = 3

export const COMPAT_FAIL_REASONS = ['NO_PLAY', 'PLAYER_ERROR', 'USER_NO_PICTURE', 'USER_NO_SOUND', 'TIMEOUT'] as const
export type CompatFailReason = (typeof COMPAT_FAIL_REASONS)[number]

export function uaHashOf(userAgent: string): string {
  return createHash('sha256').update(userAgent.trim().slice(0, 400)).digest('hex').slice(0, 32)
}

export async function compatTestVideoId(db: Db): Promise<string | null> {
  const [c] = await db
    .select({ bunnyVideoId: content.bunnyVideoId })
    .from(content)
    .where(and(eq(content.title, COMPAT_TITLE), eq(content.videoProvider, 'BUNNY'), isNull(content.deletedAt), isNotNull(content.publishedAt), isNotNull(content.bunnyVideoId)))
    .limit(1)
  return isBunnyVideoId(c?.bunnyVideoId) ? c.bunnyVideoId : null
}

export interface CompatEmbed {
  url: string
  watermark: string[]
}

/** رابط الفيديو التجريبي الموقّع للتلميذ (علامة مائية باسمه كأي فيديو محمي). null إن لم يُضبط الفيديو أو Bunny */
export async function compatEmbed(db: Db, actor: Actor, now = Date.now()): Promise<CompatEmbed | null> {
  const videoId = await compatTestVideoId(db)
  if (!videoId) return null
  const creds = await getBunnyCredentials(db)
  if (!creds) return null
  const signed = signedEmbedUrl(creds, { videoId, expiresInSeconds: BUNNY_EMBED_TTL_SECONDS * 2, viewerLabel: actor.userId.slice(0, 8), now })
  const [p] = await db.select({ phone: profiles.phone }).from(profiles).where(eq(profiles.userId, actor.userId)).limit(1)
  const last4 = p?.phone ? p.phone.replace(/\D/g, '').slice(-4) || null : null
  const date = new Date(now).toISOString().slice(0, 10)
  return { url: signed.url, watermark: [actor.fullName || actor.email, [last4 ? `…${last4}` : actor.userId.slice(0, 8), date].join(' · ')] }
}

export async function recordCompatCheck(db: Db, actor: Actor, input: { userAgent: string; passed: boolean; reason?: CompatFailReason | null; playSeconds?: number | null }): Promise<void> {
  const ua = (input.userAgent || 'unknown').slice(0, 400)
  const secs = Number.isFinite(input.playSeconds) ? Math.max(0, Math.min(9999, Number(input.playSeconds))) : null
  await db.insert(deviceCompatChecks).values({ userId: actor.userId, uaHash: uaHashOf(ua), userAgent: ua, passed: input.passed, reason: input.passed ? null : (input.reason ?? null), playSeconds: secs === null ? null : secs.toFixed(1) })
}

/** هل لهذا الجهاز فحص ناجح حديث؟ (true أيضًا إن لم يُضبط فيديو تجريبي: لا نمنع الطلبات بخلل إعداد) */
export async function compatPassed(db: Db, actor: Actor, userAgent: string, now = Date.now()): Promise<boolean> {
  if (!(await compatTestVideoId(db))) return true
  const since = new Date(now - COMPAT_VALID_DAYS * 86_400_000)
  const [row] = await db
    .select({ id: deviceCompatChecks.id })
    .from(deviceCompatChecks)
    .where(and(eq(deviceCompatChecks.userId, actor.userId), eq(deviceCompatChecks.uaHash, uaHashOf(userAgent || 'unknown')), eq(deviceCompatChecks.passed, true), gt(deviceCompatChecks.createdAt, since)))
    .limit(1)
  return Boolean(row)
}

/** يرفض الطلب إن لم ينجح فحص هذا الجهاز */
export async function assertCompat(db: Db, actor: Actor, userAgent: string): Promise<void> {
  if (!(await compatPassed(db, actor, userAgent))) throw new AppError('COMPAT_REQUIRED')
}

/** يربط آخر فحص ناجح لهذا الجهاز بالطلب الذي تلاه (يراه المالك في تفاصيل الطلب) */
export async function linkCompatToOrder(db: Db, actor: Actor, userAgent: string, orderId: string): Promise<void> {
  const [row] = await db
    .select({ id: deviceCompatChecks.id })
    .from(deviceCompatChecks)
    .where(and(eq(deviceCompatChecks.userId, actor.userId), eq(deviceCompatChecks.uaHash, uaHashOf(userAgent || 'unknown')), eq(deviceCompatChecks.passed, true), isNull(deviceCompatChecks.orderId)))
    .orderBy(desc(deviceCompatChecks.createdAt))
    .limit(1)
  if (row) await db.update(deviceCompatChecks).set({ orderId }).where(eq(deviceCompatChecks.id, row.id))
}

/** وصف مقروء للجهاز من User-Agent (لعرض المالك) */
export function describeUa(ua: string): string {
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android\s([\d.]+)/.exec(ua) ? `Android ${/Android\s([\d.]+)/.exec(ua)![1]}` : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'جهاز غير معروف'
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /SamsungBrowser\//.test(ua) ? 'Samsung Internet' : /(Chrome|CriOS)\/([\d]+)/.exec(ua) ? `Chrome ${/(?:Chrome|CriOS)\/(\d+)/.exec(ua)![1]}` : /Firefox\/(\d+)/.exec(ua) ? `Firefox ${/Firefox\/(\d+)/.exec(ua)![1]}` : /Version\/([\d.]+).*Safari/.exec(ua) ? `Safari ${/Version\/([\d.]+)/.exec(ua)![1]}` : 'متصفح غير معروف'
  return `${os} · ${br}`
}

/** نتيجة فحص الجهاز لكل طلب (للمالك في قائمة الطلبات): الجهاز كما وصفه المتصفح */
export async function compatForOrders(db: Db, orderIds: string[]): Promise<Record<string, { device: string; at: Date }>> {
  if (orderIds.length === 0) return {}
  const rows = await db
    .select({ orderId: deviceCompatChecks.orderId, userAgent: deviceCompatChecks.userAgent, createdAt: deviceCompatChecks.createdAt })
    .from(deviceCompatChecks)
    .where(and(inArray(deviceCompatChecks.orderId, orderIds), eq(deviceCompatChecks.passed, true)))
    .orderBy(desc(deviceCompatChecks.createdAt))
  const out: Record<string, { device: string; at: Date }> = {}
  for (const r of rows) if (r.orderId && !out[r.orderId]) out[r.orderId] = { device: describeUa(r.userAgent), at: r.createdAt }
  return out
}
