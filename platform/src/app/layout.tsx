import type { Metadata, Viewport } from 'next'
import { headers } from 'next/headers'
import type { ReactNode } from 'react'
import { InAppBrowserNotice } from '@/components/in-app-browser-notice'
import { PwaRegister } from '@/components/pwa-register'
import { ThemeProvider } from '@/components/theme-provider'
import { Toaster } from '@/components/ui/toast'
import { LOCALE_DIR, t } from '@/i18n'
import { LocaleProvider } from '@/i18n/client'
import { getLocale } from '@/i18n/server'
import './globals.css'

export const metadata: Metadata = {
  title: { default: t('app.name'), template: `%s · ${t('app.name')}` },
  description: t('app.description'),
  applicationName: t('app.name'),
  manifest: '/manifest.webmanifest',
  // شعار الهوية الزرقاء (بوابة مدرسة) — أسماء جديدة حتى لا يبقى المتصفح وCloudflare على الأيقونة الخضراء القديمة
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: '48x48' },
      { url: '/brand/app-icon-192.png', sizes: '192x192', type: 'image/png' }
    ],
    apple: [{ url: '/brand/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }]
  },
  appleWebApp: { capable: true, title: t('app.name'), statusBarStyle: 'default' }
}

// كل الصفحات ديناميكية: الـnonce في CSP يتغيّر لكل طلب فلا يصلح التوليد المسبق (بما فيه 404)
export const dynamic = 'force-dynamic'

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#FFFFFF' },
    { media: '(prefers-color-scheme: dark)', color: '#0E1528' }
  ],
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover'
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [nonce, locale] = await Promise.all([headers().then((h) => h.get('x-nonce') ?? undefined), getLocale()])
  return (
    <html lang={locale} dir={LOCALE_DIR[locale]} suppressHydrationWarning>
      <head>
        <link rel="preload" href="/fonts/IBMPlexSansArabic-Regular.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <link rel="preload" href="/fonts/ElMessiri-Variable.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
      </head>
      <body className="min-h-dvh font-sans">
        <LocaleProvider locale={locale}>
          <ThemeProvider nonce={nonce}>
            <InAppBrowserNotice />
            {children}
            <Toaster />
          </ThemeProvider>
        </LocaleProvider>
        <PwaRegister enabled={process.env.NODE_ENV === 'production'} />
      </body>
    </html>
  )
}
