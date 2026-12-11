import { z } from 'zod'
import { requestMeta, requireActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { AppError } from '@/server/lib/errors'
import { webkitVideoBlocked } from '@/server/services/web-video-policy.service'
import { recordMediaHeartbeat } from '@/server/services/media.service'
import { assertSameOrigin, jsonError, jsonOk } from '../../_lib'

export const dynamic = 'force-dynamic'

const schema = z.object({
  contentId: z.string().uuid(),
  viewerKey: z.string().min(8).max(64),
  position: z.number().min(0).max(24 * 3600),
  delta: z.number().min(0).max(120),
  completed: z.boolean().optional(),
  refreshEmbed: z.boolean().optional(),
  takeOver: z.boolean().optional()
})

/**
 * POST /api/v1/media/heartbeat — نبضة مشاهدة (كل 45 ثانية في الموقع أثناء التشغيل) + كشف تعدّد الأجهزة.
 * مع refreshEmbed: true يُرجع أيضًا `embed: { url, expires }` (رابط Bunny جديد لخمس دقائق) إن كان الفيديو من Bunny.
 */
export async function POST(req: Request) {
  try {
    assertSameOrigin(req)
    const actor = await requireActor()
    const parsed = schema.safeParse(await req.json())
    if (!parsed.success) throw new AppError('VALIDATION')
    const meta = await requestMeta()
    // تجديد رابط Bunny لا يُمنح لمتصفح WebKit (نفس قاعدة الصفحة)
    if (parsed.data.refreshEmbed && (await webkitVideoBlocked(await getDb(), req.headers))) throw new AppError('VIDEO_BROWSER_UNSUPPORTED')
    const r = await recordMediaHeartbeat(await getDb(), actor, { ...parsed.data, ip: meta.ip, userAgent: meta.userAgent })
    return jsonOk(r)
  } catch (err) {
    return jsonError(err)
  }
}
