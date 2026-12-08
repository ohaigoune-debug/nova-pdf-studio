'use client'

import { Radio, Video } from 'lucide-react'
import { useEffect, useState, useTransition } from 'react'
import { toast } from '@/components/ui/toast'
import { cn } from '@/lib/utils'
import { joinLiveAction } from '@/server/actions/live.actions'

type Way = 'embed' | 'app'
const KEY = 'madrasa.live.way'

function readWay(): Way | null {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'embed' || v === 'app' ? v : null
  } catch {
    return null
  }
}

/**
 * زرّا الانضمام للحصة المباشرة: «شاهد داخل المنصة» (Zoom Meeting SDK) و«افتح في تطبيق Zoom».
 * كلا الزرين يطلبان الرابط من الخادم (الذي يتحقق من الاشتراك والشروط والنافذة ويسجّل الحضور)، فلا يضيع حضور أحد.
 * يُبرَز الخيار الذي استعمله التلميذ آخر مرة على هذا الجهاز. إن لم تُهيَّأ الحصة للدخول داخل المنصة (غير Zoom مثلًا)
 * يظهر زرّ واحد يفتح الرابط.
 */
export function LiveJoinButtons({ sessionId, provider = 'ZOOM', live, open, label = 'انضمّ', tone = 'dark', className }: { sessionId: string; provider?: string; live: boolean; open: boolean; label?: string; tone?: 'dark' | 'light'; className?: string }) {
  const [pending, start] = useTransition()
  const [busy, setBusy] = useState<Way | null>(null)
  const [last, setLast] = useState<Way | null>(null)
  useEffect(() => setLast(readWay()), [])

  const go = (way: Way) => {
    setBusy(way)
    start(async () => {
      try {
        const r = await joinLiveAction({ sessionId })
        if (!r.ok) {
          toast('error', r.error.message)
          return
        }
        const embedPath = r.data.embedPath
        // لا مشاهدة داخل المنصة لهذه الحصة: نفتح الرابط (تطبيق Zoom أو غيره)
        if (way === 'embed' && embedPath) {
          try {
            localStorage.setItem(KEY, 'embed')
          } catch {}
          window.location.assign(embedPath)
          return
        }
        if (embedPath) {
          try {
            localStorage.setItem(KEY, 'app')
          } catch {}
        }
        const w = window.open(r.data.url, '_blank', 'noopener,noreferrer')
        if (!w) window.location.href = r.data.url
      } finally {
        setBusy(null)
      }
    })
  }

  // نعرف أن الحصة قابلة للدخول داخل المنصة عند أول ضغطة فقط؛ لذا نعرض الزرين دائمًا للحصص من نوع Zoom
  // ويتصرف «داخل المنصة» عند عدم التهيئة كفتح للرابط (انظر go).
  const base = 'flex h-12 w-full items-center justify-center gap-2 rounded-xl text-[15px] font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-60'
  const primary = live ? 'bg-destructive text-white hover:bg-destructive/90' : tone === 'light' ? 'bg-primary text-primary-foreground hover:bg-primary/90' : 'bg-[#C29B45] text-[#0F2544] hover:bg-[#E6CF95]'
  const secondary = tone === 'light' ? 'border border-primary/40 bg-background text-foreground hover:bg-primary/10' : 'border border-white/30 bg-white/10 text-white hover:bg-white/20'
  // غير Zoom (Meet، يوتيوب…): لا مشاهدة داخل المنصة، زرّ واحد يفتح الرابط
  if (provider !== 'ZOOM') {
    return (
      <div className={cn('flex flex-col gap-2', className)}>
        <button type="button" onClick={() => go('app')} disabled={!open || pending} className={cn(base, primary)}>
          {live ? <Radio className="size-5 animate-pulse" /> : <Video className="size-5" />} {busy ? 'جارٍ فتح الحصة…' : `${label} الآن`}
        </button>
      </div>
    )
  }
  const embedFirst = last !== 'app'
  const embedBtn = (
    <button key="embed" type="button" onClick={() => go('embed')} disabled={!open || pending} className={cn(base, embedFirst ? primary : secondary)}>
      {live ? <Radio className="size-5 animate-pulse" /> : <Video className="size-5" />} {busy === 'embed' ? 'جارٍ فتح الحصة…' : `${label} · شاهد داخل المنصة`}
    </button>
  )
  const appBtn = (
    <button key="app" type="button" onClick={() => go('app')} disabled={!open || pending} className={cn(base, embedFirst ? secondary : primary)}>
      <Video className="size-5" /> {busy === 'app' ? 'جارٍ فتح الحصة…' : 'افتح في تطبيق Zoom'}
    </button>
  )
  return <div className={cn('flex flex-col gap-2', className)}>{embedFirst ? [embedBtn, appBtn] : [appBtn, embedBtn]}</div>
}
