import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { chromeIntentUrl, detectInApp, isAndroid, isIos } from '@/lib/in-app-browser'

const UA = {
  igAndroid: 'Mozilla/5.0 (Linux; Android 13; SM-A135F Build/TP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.144 Mobile Safari/537.36 Instagram 312.0.0.32.112 Android (33/13; 450dpi; 1080x2220; samsung; SM-A135F; a13; exynos850; ar_DZ; 548323757)',
  igIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 312.0.2.17.111 (iPhone14,5; iOS 17_2; ar_DZ; ar; scale=3.00; 1170x2532; 548810210)',
  fbAndroid: 'Mozilla/5.0 (Linux; Android 12; Redmi Note 10; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/119.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/442.0.0.33.110;]',
  fbIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/440.0.0.33.110;FBBV/551234;FBDV/iPhone13,2;FBMD/iPhone;FBSN/iOS;FBSV/16.6;FBSS/3;FBLC/fr_FR]',
  messenger: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/MessengerForiOS;FBAV/440.0.0.30.106;FBDV/iPhone12,1]',
  tiktok: 'Mozilla/5.0 (Linux; Android 11; M2101K6G; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/118.0 Mobile Safari/537.36 trill_310804 BytedanceWebview/d8a21c6',
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 13; SM-A135F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  safari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1'
}

describe('كشف متصفح التطبيقات', () => {
  it('يعرف إنستغرام وفيسبوك وماسنجر وتيك توك', () => {
    expect(detectInApp(UA.igAndroid)).toBe('instagram')
    expect(detectInApp(UA.igIos)).toBe('instagram')
    expect(detectInApp(UA.fbAndroid)).toBe('facebook')
    expect(detectInApp(UA.fbIos)).toBe('facebook')
    expect(detectInApp(UA.messenger)).toBe('messenger')
    expect(detectInApp(UA.tiktok)).toBe('tiktok')
  })

  it('Chrome وSafari العاديان ليسا متصفح تطبيق', () => {
    expect(detectInApp(UA.chromeAndroid)).toBeNull()
    expect(detectInApp(UA.safari)).toBeNull()
    expect(detectInApp('')).toBeNull()
    expect(detectInApp(undefined)).toBeNull()
  })

  it('النظام: أندرويد أو آيفون', () => {
    expect(isAndroid(UA.igAndroid)).toBe(true)
    expect(isIos(UA.igAndroid)).toBe(false)
    expect(isIos(UA.igIos)).toBe(true)
  })
})

describe('رابط Chrome على أندرويد', () => {
  it('يفتح الصفحة نفسها بمسارها ومعاملاتها، مع بديل إن لم يكن Chrome مثبّتًا', () => {
    const href = 'https://madrasadz.com/student/courses/arabic-3as/order?ref=ig#form'
    const url = chromeIntentUrl(href)!
    expect(url.startsWith('intent://madrasadz.com/student/courses/arabic-3as/order?ref=ig#form#Intent;')).toBe(true)
    expect(url).toContain('scheme=https;')
    expect(url).toContain('package=com.android.chrome;')
    expect(url).toContain(`S.browser_fallback_url=${encodeURIComponent(href)};`)
    expect(url.endsWith(';end')).toBe(true)
  })

  it('يرفض ما ليس http(s)', () => {
    expect(chromeIntentUrl('javascript:alert(1)')).toBeNull()
    expect(chromeIntentUrl('not a url')).toBeNull()
  })
})

describe('التركيب في الصفحات', () => {
  it('الشريط في التخطيط العام، والتنبيه غير القابل للإغلاق داخل فحص الجهاز', () => {
    const layout = readFileSync(join(process.cwd(), 'src', 'app', 'layout.tsx'), 'utf8')
    expect(layout).toContain('<InAppBrowserNotice />')
    const gate = readFileSync(join(process.cwd(), 'src', 'components', 'academy', 'device-compat-gate.tsx'), 'utf8')
    expect(gate).toContain('<InAppBrowserNotice variant="gate" />')
  })
})
