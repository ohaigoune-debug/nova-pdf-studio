import { ShieldCheck } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { errorMessage, t } from '@/i18n'
import { getDb } from '@/server/db/client'
import type { Actor } from '@/server/lib/actor'
import { isAppError } from '@/server/lib/errors'
import { iosAppLink } from '@/server/services/ios-app.service'
import { bunnyEmbedForViewer } from '@/server/services/media.service'
import { webkitVideoBlocked } from '@/server/services/web-video-policy.service'
import { SecureBunnyPlayer } from './secure-video-player'

/**
 * فيديو Bunny داخل الدرس: الخادم يتحقق من الأحقية ويوقّع رابط التضمين (خمس دقائق، والمشغّل يجدّده عبر النبضة) لهذا المشاهد،
 * ثم يرسم المشغّل مع العلامة المائية الشخصية. الزائر لا يرى إلا المحتوى العام.
 */
export async function BunnyMedia({ contentId, actor }: { contentId: string; actor: Actor | null }) {
  if (!actor) return <p className="text-sm text-muted-foreground">{t('activate.needLogin')}</p>
  try {
    // Safari/iOS: لا رابط ولا مشغّل (لا DRM هناك فيُسجَّل الفيديو). الحجب في الخادم قبل توقيع الرابط
    const db = await getDb()
    if (await webkitVideoBlocked(db)) {
      const app = await iosAppLink(db)
      return (
        <div className="rounded-lg border bg-muted/40 p-4 text-sm" role="alert">
          <p className="mb-3">{errorMessage('VIDEO_BROWSER_UNSUPPORTED')}</p>
          {app ? (
            <a href={app.url} className="inline-block rounded-md bg-primary px-4 py-2 font-bold text-primary-foreground">
              حمّل تطبيق الآيفون
            </a>
          ) : null}
        </div>
      )
    }
    const embed = await bunnyEmbedForViewer(db, actor, contentId)
    return (
      <div>
        <Badge variant="success" className="mb-2 inline-flex items-center gap-1">
          <ShieldCheck className="size-3" /> {t('media.protectedBadge')}
        </Badge>
        <SecureBunnyPlayer src={embed.url} expires={embed.expires} contentId={embed.contentId} watermark={embed.watermark} title={embed.title} />
      </div>
    )
  } catch (e) {
    if (isAppError(e)) return <p className="text-sm text-muted-foreground">{errorMessage(e.code)}</p>
    throw e
  }
}
