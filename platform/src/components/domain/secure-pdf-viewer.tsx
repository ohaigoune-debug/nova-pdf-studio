'use client'

import { Download, FileText, Maximize2 } from 'lucide-react'
import { useMemo } from 'react'
import { Alert } from '@/components/ui/misc'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { deviceViewerKey } from './device-key'

const viewerKey = deviceViewerKey

/**
 * ملف PDF في الدرس: بطاقة بزرّين بدل رسم الصفحات داخل المنصة (قرار المالك، 10 ديسمبر 2026) —
 * كان الرسم الداخلي يبقى أبيض على بعض الهواتف. «فتح الملف» يعرضه في نافذة كاملة بعارض الهاتف نفسه،
 * و«تنزيل» يظهر إن سمح الأستاذ. الملف في الحالتين مختوم في الخادم باسم المشاهد وأرقام تهميشه.
 * تُسجَّل نبضة مشاهدة عند الفتح أو التنزيل.
 */
export function SecurePdfViewer({ src, contentId, allowDownload, watermark, track = true }: { src: string; contentId: string; allowDownload: boolean; watermark: string[]; track?: boolean }) {
  const key = useMemo(() => viewerKey(), [])
  const ping = () => {
    if (!track) return
    void fetch('/api/v1/media/heartbeat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contentId, viewerKey: key, position: 0, delta: 0 }) }).catch(() => {})
  }
  const viewSrc = `${src}#toolbar=${allowDownload ? 1 : 0}&navpanes=0&view=FitH`
  return (
    <div className="min-w-0 space-y-3 overflow-hidden rounded-xl border bg-card p-4" data-pdf-card>
      <div className="flex items-center gap-3">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <FileText className="size-6" />
        </span>
        <span className="min-w-0">
          <span className="block font-semibold">{t('media.pdfCardTitle')}</span>
          <span className="block truncate font-mono text-[11px] text-muted-foreground" dir="ltr">
            {watermark.join(' · ')}
          </span>
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild size="sm">
          <a href={viewSrc} target="_blank" rel="noreferrer" onClick={ping}>
            <Maximize2 className="size-4" /> {t('media.openPdf')}
          </a>
        </Button>
        {allowDownload ? (
          <Button asChild variant="outline" size="sm">
            <a href={src} download onClick={ping}>
              <Download className="size-4" /> {t('media.downloadPdf')}
            </a>
          </Button>
        ) : null}
      </div>
      <Alert tone="info" className="text-xs">
        {t('media.watermarkHint')}
      </Alert>
    </div>
  )
}
