'use client'

import { Copy, ExternalLink, TriangleAlert, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { chromeIntentUrl, detectInApp, IN_APP_NAME_AR, isAndroid, isIos, type InAppApp } from '@/lib/in-app-browser'

const DISMISS_KEY = 'mdz.inAppNotice.dismissed'

/**
 * تنبيه «افتح المنصة في Chrome» لمن دخل من متصفح تطبيق (إنستغرام، فيسبوك…).
 * - variant="banner": شريط أعلى كل الصفحات، يُغلق للجلسة.
 * - variant="gate": داخل فحص الجهاز قبل الطلب، لا يُغلق (الفحص والدفع هناك يفشلان غالبًا).
 * يُقرأ الـUser-Agent بعد التركيب فقط، فلا اختلاف بين ما يرسمه الخادم والمتصفح.
 */
export function InAppBrowserNotice({ variant = 'banner' }: { variant?: 'banner' | 'gate' }) {
  const [env, setEnv] = useState<{ app: InAppApp; android: boolean; ios: boolean; href: string } | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const ua = navigator.userAgent
    const app = detectInApp(ua)
    if (!app) return
    setEnv({ app, android: isAndroid(ua), ios: isIos(ua), href: window.location.href })
    if (variant === 'banner') {
      try {
        setDismissed(sessionStorage.getItem(DISMISS_KEY) === '1')
      } catch {
        /* التخزين ممنوع في بعض متصفحات التطبيقات: يبقى الشريط ظاهرًا */
      }
    }
  }, [variant])

  if (!env || dismissed) return null

  const name = IN_APP_NAME_AR[env.app]
  const intent = env.android ? chromeIntentUrl(env.href) : null

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(env.href)
    } catch {
      const el = document.createElement('textarea')
      el.value = env.href
      document.body.appendChild(el)
      el.select()
      try {
        document.execCommand('copy')
      } catch {
        /* لا شيء: يبقى الرابط ظاهرًا في الشريط */
      }
      el.remove()
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 2500)
  }

  const dismiss = () => {
    setDismissed(true)
    try {
      sessionStorage.setItem(DISMISS_KEY, '1')
    } catch {
      /* لا شيء */
    }
  }

  const box =
    variant === 'banner'
      ? 'relative border-b border-amber-500/40 bg-amber-50 px-4 py-3 text-amber-950 dark:bg-amber-950/60 dark:text-amber-50'
      : 'rounded-xl border-2 border-amber-500/50 bg-amber-50 p-4 text-amber-950 dark:bg-amber-950/50 dark:text-amber-50'

  return (
    <div role="alert" className={box} data-testid="in-app-notice">
      <div className="mx-auto flex max-w-3xl flex-col gap-2">
        <p className="flex items-start gap-2 pe-8 text-sm font-semibold">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          <span>
            أنت تتصفّح المنصة من داخل {name}، وهو لا يشغّل الدروس المحمية جيدًا وقد يتعطّل فيه الدفع.{' '}
            {env.ios ? 'افتح المنصة في Safari أو Chrome.' : 'افتح المنصة في Chrome.'}
          </span>
        </p>
        {intent ? (
          <a href={intent} className="inline-flex h-11 items-center justify-center gap-2 rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground shadow-sm">
            <ExternalLink className="size-4" /> افتح في Chrome
          </a>
        ) : (
          <p className="text-sm">
            اضغط على النقاط الثلاث <b>⋯</b> أعلى الشاشة، ثم اختر <b>«فتح في المتصفح الخارجي»</b> (أو «Open in browser»). أو انسخ الرابط والصقه في {env.ios ? 'Safari' : 'Chrome'}.
          </p>
        )}
        <Button type="button" variant="outline" size="sm" onClick={copy}>
          <Copy className="size-4" /> {copied ? 'نُسخ الرابط ✔' : 'انسخ رابط الصفحة'}
        </Button>
      </div>
      {variant === 'banner' ? (
        <button type="button" onClick={dismiss} aria-label="إغلاق" className="absolute end-2 top-2 rounded p-2 opacity-70 hover:opacity-100">
          <X className="size-4" />
        </button>
      ) : null}
    </div>
  )
}
