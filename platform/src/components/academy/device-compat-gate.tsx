'use client'

import { CheckCircle2, MonitorSmartphone, ShieldCheck, TriangleAlert } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { InAppBrowserNotice } from '@/components/in-app-browser-notice'
import { Button } from '@/components/ui/button'
import { compatEmbedAction, recordCompatAction } from '@/server/actions/device-compat.actions'
import type { CompatFailReason } from '@/server/services/device-compat.service'

const MIN_PLAY = 3
/** إن لم يتقدّم الفيديو في هذه المدة بعد تحميل المشغّل نعدّه فاشلًا (الحماية ترفض الجهاز غالبًا) */
const TIMEOUT_MS = 45_000
const ALLOW = 'accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture'

type Phase = 'idle' | 'loading' | 'playing' | 'confirm' | 'failed' | 'done'

const FAIL_TEXT: Record<CompatFailReason, string> = {
  NO_PLAY: 'لم يبدأ الفيديو.',
  PLAYER_ERROR: 'رفض مشغّل الحماية تشغيل الفيديو على هذا الجهاز.',
  USER_NO_PICTURE: 'لم تظهر لك الصورة.',
  USER_NO_SOUND: 'لم يصلك الصوت.',
  TIMEOUT: 'لم يتقدّم الفيديو، وغالبًا يرفض هذا الجهاز أو المتصفح شروط حماية المحتوى.'
}

function parseMsg(raw: unknown): { event?: string; seconds?: number } | null {
  try {
    const d = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!d || typeof d !== 'object' || (d as { context?: string }).context !== 'player.js') return null
    const o = d as { event?: string; value?: { seconds?: number } | unknown }
    const v = o.value as { seconds?: number } | undefined
    return { event: o.event, seconds: typeof v === 'object' && v ? v.seconds : undefined }
  } catch {
    return null
  }
}

/**
 * قفل «فحص توافق الجهاز قبل الدفع» (قرار المالك 8 ديسمبر 2026): لا يظهر نموذج الطلب حتى يشغَّل فيديو تجريبي محمي
 * على جهاز التلميذ فعلًا (تقدّم ≥ 3 ثوانٍ بلا خطأ) ويؤكد أنه رأى الصورة وسمع الصوت. الفشل يُسجَّل بسببه،
 * والتلميذ يرى الحلول ويعيد المحاولة. والخادم نفسه يرفض الطلب بلا فحص ناجح لنفس الجهاز، فلا يُتجاوز من المتصفح.
 */
export function DeviceCompatGate({ required, initiallyPassed, children }: { required: boolean; initiallyPassed: boolean; children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>(!required || initiallyPassed ? 'done' : 'idle')
  const [embed, setEmbed] = useState<{ url: string; watermark: string[] } | null>(null)
  const [reason, setReason] = useState<CompatFailReason | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const maxSec = useRef(0)
  const gotEvent = useRef(false)
  const phaseRef = useRef<Phase>(phase)
  phaseRef.current = phase

  const fail = useCallback((r: CompatFailReason) => {
    if (phaseRef.current === 'failed' || phaseRef.current === 'done') return
    setReason(r)
    setPhase('failed')
    void recordCompatAction({ passed: false, reason: r, playSeconds: maxSec.current })
  }, [])

  const start = async () => {
    setErr(null)
    setReason(null)
    maxSec.current = 0
    gotEvent.current = false
    setPhase('loading')
    const r = await compatEmbedAction()
    if (!r.ok) {
      setErr(r.error.message)
      setPhase('idle')
      return
    }
    if (!r.data) {
      // لم يُضبط الفيديو التجريبي: لا نحبس التلميذ
      setPhase('done')
      return
    }
    setEmbed(r.data)
    setPhase('playing')
  }

  const subscribe = useCallback(() => {
    const w = frame.current?.contentWindow
    if (!w) return
    for (const ev of ['ready', 'play', 'timeupdate', 'ended', 'error']) w.postMessage(JSON.stringify({ context: 'player.js', version: '0.0.11', method: 'addEventListener', value: ev, listener: ev }), '*')
  }, [])

  // رسائل مشغّل Bunny (player.js): تقدّم الزمن والأخطاء
  useEffect(() => {
    if (phase !== 'playing') return
    const onMsg = (e: MessageEvent) => {
      if (!e.origin.includes('mediadelivery.net')) return
      const m = parseMsg(e.data)
      if (!m) return
      gotEvent.current = true
      // المشغّل يعلن جاهزيته: نشترك الآن (الاشتراك قبل جاهزيته يُتجاهل)
      if (m.event === 'ready') subscribe()
      if (m.event === 'ended' && maxSec.current > 0) setPhase('confirm')
      if (m.event === 'error') fail('PLAYER_ERROR')
      if (m.event === 'timeupdate' && typeof m.seconds === 'number') {
        maxSec.current = Math.max(maxSec.current, m.seconds)
        if (maxSec.current >= MIN_PLAY) setPhase('confirm')
      }
    }
    window.addEventListener('message', onMsg)
    // نعيد الاشتراك كل ثانية حتى تصل أول رسالة (بعض المتصفحات تهمل الاشتراك المبكر)
    const retry = setInterval(() => {
      if (!gotEvent.current) subscribe()
    }, 1000)
    // إن لم تصلنا أي رسالة من المشغّل إطلاقًا لا نحبس التلميذ: يسأله الفحص عمّا رآه وسمعه فعلًا
    const noEvents = setTimeout(() => {
      if (!gotEvent.current) setPhase('confirm')
    }, 15_000)
    const timer = setTimeout(() => {
      if (maxSec.current < MIN_PLAY && gotEvent.current) fail(maxSec.current > 0 ? 'TIMEOUT' : 'NO_PLAY')
    }, TIMEOUT_MS)
    return () => {
      window.removeEventListener('message', onMsg)
      clearInterval(retry)
      clearTimeout(noEvents)
      clearTimeout(timer)
    }
  }, [phase, fail, subscribe])


  const confirmYes = async () => {
    const r = await recordCompatAction({ passed: true, playSeconds: maxSec.current })
    if (!r.ok) {
      setErr(r.error.message)
      return
    }
    setPhase('done')
  }

  if (phase === 'done') return <>{children}</>

  return (
    <section className="space-y-3 rounded-2xl border-2 border-primary/40 bg-card p-4 shadow-soft" aria-label="فحص توافق الجهاز">
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
          <MonitorSmartphone className="size-5" />
        </span>
        <div>
          <h2 className="font-bold">خطوة واحدة قبل الطلب: افحص جهازك</h2>
          <p className="text-sm text-muted-foreground">دروسنا محمية، وبعض الأجهزة القديمة لا تشغّلها. شغّل الفيديو القصير التالي للتأكد أن جهازك يعرضه بالصورة والصوت. لا يمكن إتمام الطلب قبل نجاح هذا الفحص.</p>
        </div>
      </div>

      <InAppBrowserNotice variant="gate" />

      {phase === 'idle' || phase === 'loading' ? (
        <Button className="w-full" size="lg" onClick={start} loading={phase === 'loading'}>
          <ShieldCheck className="size-4" /> ابدأ فحص الجهاز
        </Button>
      ) : null}

      {phase === 'playing' || phase === 'confirm' ? (
        <>
          <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black" onContextMenu={(e) => e.preventDefault()}>
            {embed ? <iframe ref={frame} src={embed.url} title="فيديو تجريبي" className="absolute inset-0 h-full w-full border-0" allow={ALLOW} referrerPolicy="strict-origin-when-cross-origin" onLoad={subscribe} /> : null}
            <div className="pointer-events-none absolute left-2 top-2 z-10 rounded bg-black/35 px-2 py-1 font-mono text-[11px] leading-tight text-white/85" dir="ltr">
              {embed?.watermark.map((l) => (
                <span key={l} className="block">
                  {l}
                </span>
              ))}
            </div>
          </div>
          {phase === 'playing' ? <p className="text-center text-sm font-semibold">اضغط زر التشغيل في الفيديو وشاهده بضع ثوانٍ…</p> : null}
        </>
      ) : null}

      {phase === 'confirm' ? (
        <div className="space-y-2 rounded-xl bg-success/10 p-3">
          <p className="flex items-center gap-2 text-sm font-bold">
            <CheckCircle2 className="size-5 text-success" /> اشتغل الفيديو. هل رأيت الصورة بوضوح وسمعت الصوت؟
          </p>
          <div className="grid gap-2 sm:grid-cols-3">
            <Button onClick={confirmYes}>نعم، رأيت وسمعت</Button>
            <Button variant="outline" onClick={() => fail('USER_NO_PICTURE')}>
              لا أرى صورة
            </Button>
            <Button variant="outline" onClick={() => fail('USER_NO_SOUND')}>
              لا أسمع صوتًا
            </Button>
          </div>
        </div>
      ) : null}

      {phase === 'failed' ? (
        <div className="space-y-3 rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-sm">
          <p className="flex items-center gap-2 font-bold text-destructive">
            <TriangleAlert className="size-5" /> لم ينجح الفحص: {reason ? FAIL_TEXT[reason] : ''}
          </p>
          <p>جرّب أحد هذه الحلول ثم أعد الفحص:</p>
          <ul className="list-disc space-y-1 ps-5">
            <li>افتح الموقع من <b>هاتف أو حاسوب آخر</b> أحدث.</li>
            <li>حدّث المتصفح إلى آخر إصدار، أو استعمل <b>Chrome</b> (أندرويد وحاسوب) أو <b>Safari</b> (آيفون).</li>
            <li>على آيفون يمكنك استعمال <b>تطبيق مدرسة</b> من App Store.</li>
          </ul>
          <p className="text-xs text-muted-foreground">إن لم تنجح كل المحاولات تواصل مع الإدارة وسنساعدك.</p>
          <Button onClick={start} className="w-full">
            أعد الفحص
          </Button>
        </div>
      ) : null}
      {err ? <p className="text-sm text-destructive">{err}</p> : null}
    </section>
  )
}
