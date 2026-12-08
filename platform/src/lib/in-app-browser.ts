/**
 * متصفحات التطبيقات (إنستغرام، فيسبوك، تيك توك…): يفتح فيها التلميذ رابط المنصة من منشور أو إعلان،
 * وهي لا تشغّل الفيديو المحمي بثبات، وتفقد الجلسة، وتتغيّر بصمتها عن Chrome فيُطلب فحص الجهاز مرتين.
 * طلب المالك (8 ديسمبر 2026): نوجّههم إلى Chrome (أندرويد) أو Safari (آيفون) قبل أي مشكلة.
 */
export type InAppApp = 'instagram' | 'facebook' | 'messenger' | 'tiktok' | 'snapchat'

export const IN_APP_NAME_AR: Record<InAppApp, string> = {
  instagram: 'إنستغرام',
  facebook: 'فيسبوك',
  messenger: 'ماسنجر',
  tiktok: 'تيك توك',
  snapchat: 'سناب شات'
}

/** أيّ تطبيق يحتضن هذا المتصفح؟ null = متصفح عادي */
export function detectInApp(ua: string | null | undefined): InAppApp | null {
  const s = ua ?? ''
  if (/Instagram/i.test(s)) return 'instagram'
  // ماسنجر قبل فيسبوك: بصمته تحمل FBAN أيضًا
  if (/MessengerForiOS|FB_IAB\/MESSENGER|Orca-Android|MessengerLite/i.test(s)) return 'messenger'
  if (/FBAN|FBAV|FB_IAB|FBIOS|FB4A/i.test(s)) return 'facebook'
  if (/musical_ly|BytedanceWebview|TikTok|trill_|ByteLocale/i.test(s)) return 'tiktok'
  if (/Snapchat/i.test(s)) return 'snapchat'
  return null
}

export function isAndroid(ua: string | null | undefined): boolean {
  return /Android/i.test(ua ?? '')
}

export function isIos(ua: string | null | undefined): boolean {
  return /iPhone|iPad|iPod/i.test(ua ?? '')
}

/**
 * رابط يفتح الصفحة نفسها في Chrome على أندرويد (intent)؛ إن لم يكن Chrome مثبّتًا يفتحها المتصفح الافتراضي.
 * لا يعمل إلا لروابط http(s).
 */
export function chromeIntentUrl(href: string): string | null {
  let u: URL
  try {
    u = new URL(href)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const scheme = u.protocol.slice(0, -1)
  return `intent://${u.host}${u.pathname}${u.search}${u.hash}#Intent;scheme=${scheme};package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(href)};end`
}
