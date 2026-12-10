import { ShieldCheck } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { t } from '@/i18n'
import type { Actor } from '@/server/lib/actor'
import { ANON_VIEWER, signMediaUrl, signPdfMediaUrl } from '@/server/services/media.service'
import { BunnyMedia } from './bunny-media'
import { SecurePdfViewer } from './secure-pdf-viewer'
import { SecureVideoPlayer, SecureYouTubePlayer } from './secure-video-player'
import { YouTubeEmbed } from './youtube-embed'
import { youtubeEmbedUrl } from '@/server/lib/youtube'

export interface LessonMediaItem {
  id: string
  type: string
  title: string
  videoProvider: string | null
  youtubeId: string | null
  allowDownload: boolean
  fileId: string | null
  fileMime: string | null
  fileStatus: string | null
}

/**
 * يختار العارض المناسب: يوتيوب مضمّن، فيديو خاص محمي، PDF مختوم، صورة/صوت عبر رابط موقّع.
 * الرابط الموقّع يُولَّد في الخادم لهوية المشاهد الحالية فقط.
 */
export function LessonMedia({ item, actor }: { item: LessonMediaItem; actor: Actor | null }) {
  // درس الدورة: فيديو وPDF معًا — الفيديو أولًا (يمينًا على الحاسوب، وفي الأعلى على الهاتف) ثم الملف
  const video = item.videoProvider === 'YOUTUBE' || item.videoProvider === 'BUNNY' ? VideoPart({ item, actor }) : null
  const file = item.videoProvider === 'YOUTUBE' || item.videoProvider === 'BUNNY' ? (item.fileMime === 'application/pdf' ? FilePart({ item, actor }) : null) : FilePart({ item, actor })
  if (video && file)
    return (
      // grid-cols-1 + min-w-0: سطر الختم الطويل في بطاقة الملف كان يمدّ العمود فيخرج الفيديو عن الشاشة على الهاتف
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div data-lesson-part="video" className="min-w-0">{video}</div>
        <div data-lesson-part="file" className="min-w-0">{file}</div>
      </div>
    )
  return video ?? file
}

function VideoPart({ item, actor }: { item: LessonMediaItem; actor: Actor | null }) {
  if (item.videoProvider === 'YOUTUBE' && item.youtubeId) {
    // تلميذ أو أستاذ مسجّل: علامة مائية وحدّ جهاز واحد وسجل مشاهدة؛ الزائر يرى الدرس العام كما هو.
    if (!actor) return <YouTubeEmbed youtubeId={item.youtubeId} title={item.title} />
    const date = new Date().toISOString().slice(0, 10)
    const marks = [actor.email || actor.fullName, `${date} · ${actor.userId.slice(0, 8)}`]
    return <SecureYouTubePlayer src={youtubeEmbedUrl(item.youtubeId, { protectedPlayer: true })} contentId={item.id} watermark={marks} title={item.title} />
  }
  if (item.videoProvider === 'BUNNY') return <BunnyMedia contentId={item.id} actor={actor} />
  return null
}

function FilePart({ item, actor }: { item: LessonMediaItem; actor: Actor | null }) {
  if (!item.fileId || !item.fileMime) return null
  if (item.fileStatus && item.fileStatus !== 'READY') return <p className="text-sm text-muted-foreground">{t('errors.MEDIA_NOT_READY')}</p>
  const viewerId = actor?.userId ?? ANON_VIEWER
  const src = item.fileMime === 'application/pdf' ? signPdfMediaUrl(item.fileId, item.id, viewerId) : signMediaUrl(item.fileId, item.id, viewerId)
  const date = new Date().toISOString().slice(0, 10)
  const watermark = actor ? [actor.email || actor.fullName, `${date} · ${actor.userId.slice(0, 8)}`] : ['madrasa · public', date]
  const track = !!actor
  const protectedBadge = (
    <Badge variant="success" className="mb-2 inline-flex items-center gap-1">
      <ShieldCheck className="size-3" /> {t('media.protectedBadge')}
    </Badge>
  )
  if (item.fileMime.startsWith('video/')) {
    return (
      <div>
        {protectedBadge}
        {actor ? <SecureVideoPlayer src={src} contentId={item.id} watermark={watermark} /> : <p className="text-sm text-muted-foreground">{t('activate.needLogin')}</p>}
      </div>
    )
  }
  if (item.fileMime === 'application/pdf') {
    return (
      <div>
        {protectedBadge}
        <SecurePdfViewer src={src} contentId={item.id} allowDownload={item.allowDownload} watermark={watermark} track={track} />
      </div>
    )
  }
  if (item.fileMime.startsWith('image/')) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt={item.title} className="max-h-[70vh] w-auto rounded-xl border" onContextMenu={undefined} />
  }
  if (item.fileMime.startsWith('audio/')) {
    return <audio src={src} controls controlsList="nodownload" className="w-full" />
  }
  return null
}
