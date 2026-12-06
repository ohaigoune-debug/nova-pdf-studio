import { eq } from 'drizzle-orm'
import { headers } from 'next/headers'
import type { Db } from '@/server/db/connect'
import { appSettings } from '@/server/db/schema'
import { assertRole, type Actor } from '@/server/lib/actor'
import { writeAudit } from '@/server/lib/audit'
import { isIosStudyOnly } from '@/server/lib/ios-study'
import { ttlDelete, ttlMemo } from '@/server/lib/ttl-cache'
import { isWebKitOnlyBrowser } from '@/lib/web-video-policy'

const KEY = 'web.block_webkit_video'

/** مفعّل افتراضيًا (لا صف = منع). يوقفه المشرف عند تفعيل FairPlay في Bunny. */
export async function loadWebkitVideoBlock(db: Db): Promise<boolean> {
  const [row] = await db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, KEY)).limit(1)
  return row?.value !== 'off'
}

export async function webkitVideoBlockEnabled(db: Db): Promise<boolean> {
  return ttlMemo(KEY, 30_000, () => loadWebkitVideoBlock(db))
}

export async function setWebkitVideoBlock(db: Db, actor: Actor, enabled: boolean): Promise<boolean> {
  assertRole(actor, 'SUPER_ADMIN')
  const before = await loadWebkitVideoBlock(db)
  const value = enabled ? 'on' : 'off'
  await db.insert(appSettings).values({ key: KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date() } })
  ttlDelete(KEY)
  await writeAudit(db, { actorUserId: actor.userId, workspaceId: null, action: 'settings.webkit_video_block', entityType: 'settings', entityId: null, oldValue: { enabled: before }, newValue: { enabled } })
  return enabled
}

/** هل يُمنع هذا الطلب (متصفح) من فيديو Bunny؟ تطبيقا مدرسة مستثنيان: الآيفون يحجب التسجيل بنفسه */
export async function webkitVideoBlocked(db: Db, h?: Headers): Promise<boolean> {
  const hd = h ?? (await headers())
  if (!isWebKitOnlyBrowser(hd.get('user-agent'))) return false
  if (hd.get('x-madrasa-app') === '1') return false
  if (!h && (await isIosStudyOnly())) return false
  if (h && hd.get('x-madrasa-ios-presentation') === 'study-only') return false
  return webkitVideoBlockEnabled(db)
}
