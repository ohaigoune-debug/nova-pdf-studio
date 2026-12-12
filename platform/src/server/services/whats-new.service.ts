import { and, desc, eq, gte, inArray, isNull } from 'drizzle-orm'
import type { Db } from '@/server/db/connect'
import { appSettings, content, notifications } from '@/server/db/schema'
import { assertRole, type Actor } from '@/server/lib/actor'
import { writeAudit } from '@/server/lib/audit'
import { classifyContent } from '@/server/lib/course-sections'
import { ttlDelete, ttlMemo } from '@/server/lib/ttl-cache'

/**
 * نافذة «جديد منذ آخر زيارة» (12 ديسمبر 2026): عند دخول التلميذ إلى رئيسيته تظهر له إشعارات المحتوى الجديد
 * غير المقروءة (درس، ملف، تمرين، اختبار) بأزرار «ادخل»، و«لاحقًا» تُعلِّمها مقروءة فلا تعود.
 * لا جدول جديد: تُبنى على الإشعارات التي تُسجَّل أصلًا عند النشر.
 */
const KEY = 'student.whats_new_popup'
const TYPES = ['NEW_FILE', 'NEW_ASSIGNMENT', 'NEW_QUIZ'] as const
const MAX_AGE_DAYS = 21
export const WHATS_NEW_SHOWN = 3

export async function whatsNewEnabled(db: Db): Promise<boolean> {
  return ttlMemo(KEY, 15_000, async () => {
    const [row] = await db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, KEY)).limit(1)
    return row?.value !== false
  })
}

export async function setWhatsNewEnabled(db: Db, actor: Actor, on: boolean): Promise<boolean> {
  assertRole(actor, 'SUPER_ADMIN')
  await db.insert(appSettings).values({ key: KEY, value: on }).onConflictDoUpdate({ target: appSettings.key, set: { value: on, updatedAt: new Date() } })
  ttlDelete(KEY)
  await writeAudit(db, { actorUserId: actor.userId, workspaceId: null, action: 'settings.whats_new_popup', entityType: 'settings', entityId: null, newValue: { on } })
  return on
}

export type WhatsNewKind = 'lesson' | 'file' | 'homework' | 'test' | 'content'
export interface WhatsNewItem {
  id: string
  kind: WhatsNewKind
  title: string
  href: string
}

const KIND_OF: Record<string, WhatsNewKind> = { lessons: 'lesson', videos: 'lesson', files: 'file', homework: 'homework', tests: 'test' }

/** العنوان كما سُجِّل في الإشعار دون البادئة («درس جديد في …: » أو «محتوى جديد: ») */
function cleanTitle(t: string): string {
  const i = t.lastIndexOf(': ')
  return (i >= 0 ? t.slice(i + 2) : t).trim()
}

export async function whatsNewFor(db: Db, actor: Actor, now = new Date()): Promise<{ items: WhatsNewItem[]; total: number }> {
  if (actor.role !== 'STUDENT' || !(await whatsNewEnabled(db))) return { items: [], total: 0 }
  const since = new Date(now.getTime() - MAX_AGE_DAYS * 86_400_000)
  const rows = await db
    .select({ id: notifications.id, type: notifications.type, title: notifications.title, link: notifications.link })
    .from(notifications)
    .where(and(eq(notifications.userId, actor.userId), isNull(notifications.readAt), inArray(notifications.type, [...TYPES]), gte(notifications.createdAt, since)))
    .orderBy(desc(notifications.createdAt))
    .limit(30)
  // رابط واحد مرة واحدة، والروابط الداخلية للتلميذ وحدها
  const seen = new Set<string>()
  const list = rows.filter((r) => r.link?.startsWith('/student/') && !seen.has(r.link) && seen.add(r.link))
  const slugs = list.map((r) => r.link!.match(/^\/student\/lessons\/([^/?#]+)/)?.[1]).filter((s): s is string => !!s).map(decodeURIComponent)
  const meta = slugs.length
    ? await db.select({ slug: content.slug, title: content.title, type: content.type, courseSection: content.courseSection, publishedAt: content.publishedAt, deletedAt: content.deletedAt }).from(content).where(inArray(content.slug, slugs))
    : []
  const bySlug = new Map(meta.map((m) => [m.slug, m]))
  const items: WhatsNewItem[] = []
  for (const r of list) {
    const slug = r.link!.match(/^\/student\/lessons\/([^/?#]+)/)?.[1]
    const m = slug ? bySlug.get(decodeURIComponent(slug)) : undefined
    // محتوى حُذف أو أُلغي نشره بعد الإشعار: لا يُعرض
    if (slug && (!m || m.deletedAt || !m.publishedAt)) continue
    const kind: WhatsNewKind = m ? (KIND_OF[m.courseSection ?? classifyContent({ title: m.title, type: m.type })] ?? 'content') : r.type === 'NEW_QUIZ' ? 'test' : r.type === 'NEW_ASSIGNMENT' ? 'homework' : 'content'
    items.push({ id: r.id, kind, title: m?.title ?? cleanTitle(r.title), href: r.link! })
  }
  return { items: items.slice(0, WHATS_NEW_SHOWN), total: items.length }
}

/** «لاحقًا» أو «ادخل»: تُعلَّم مقروءة (إشعارات التلميذ نفسه فقط) */
export async function dismissWhatsNew(db: Db, actor: Actor, ids: string[]): Promise<void> {
  if (!ids.length) return
  await db.update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.userId, actor.userId), inArray(notifications.id, ids), isNull(notifications.readAt)))
}
