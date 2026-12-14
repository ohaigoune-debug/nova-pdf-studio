import Link from 'next/link'
import { headers } from 'next/headers'
import { LogIn, UserPlus } from 'lucide-react'
import { Suspense, type ReactNode } from 'react'
import { Logo } from '@/components/brand/logo'
import { ThemeToggle } from '@/components/theme-toggle'
import { Button } from '@/components/ui/button'
import { LocaleSwitcher } from '@/components/locale-switcher'
import { LevelPicker } from '@/components/level-picker'
import { PublicNav, type PublicLink } from '@/components/layout/public-nav'
import { FOOTER_EXTRA, MAIN_SECTIONS } from '@/lib/sections'
import { savedLevelCode } from '@/server/queries/level-scope'
import { getT } from '@/i18n/server'
import { getCurrentActor, homeFor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { playBacHiddenHere } from '@/server/services/ios-only.service'
import { getHiddenPublicEntries } from '@/server/services/public-menu.service'
import { LEVEL_PICKER_KEY } from '@/lib/public-menu'
import { IOS_PRESENTATION_HEADER, IOS_PRESENTATION_VALUE } from '@/lib/ios-presentation'

export default async function PublicLayout({ children }: { children: ReactNode }) {
  // Stable native presentation. The website keeps its complete navigation when
  // the preference is absent; no permissions or sales rules depend on it.
  if ((await headers()).get(IOS_PRESENTATION_HEADER) === IOS_PRESENTATION_VALUE) {
    return <div className="mx-auto min-h-dvh w-full max-w-4xl px-4 py-5 sm:px-6"><header className="mb-5 flex items-center justify-between gap-3 border-b pb-4"><Link href="/ios"><Logo width={136} /></Link><LocaleSwitcher /></header><main>{children}</main><footer className="mt-8 border-t py-5"><Link href="/privacy" className="text-sm text-primary underline">{(await getT()).t('public.privacy')}</Link></footer></div>
  }
  const [actor, { t }, saved, db] = await Promise.all([getCurrentActor(), getT(), savedLevelCode(), getDb()])
  // بنك البكالوريات في تطبيق آيفون وحده ما لم يُظهره المشرف
  const [bacHidden, publicHidden] = await Promise.all([playBacHiddenHere(db, actor?.role), getHiddenPublicEntries(db)])
  // تبويبات أخفاها المشرف من «أقسام حساب التلميذ ← الواجهة العامّة» (من التنقّل فقط؛ الصفحات تبقى تعمل)
  const links: PublicLink[] = MAIN_SECTIONS.filter((s) => !(bacHidden && s.href === '/bac') && !publicHidden.includes(s.href)).map((s) => ({ href: s.href, label: s.label }))
  const showLevelPicker = !publicHidden.includes(LEVEL_PICKER_KEY)
  const legal = [
    { href: '/privacy', label: t('public.privacy') },
    { href: '/delete-account', label: t('public.deleteAccount') }
  ]
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-40 brand-header backdrop-blur-xl">
        <div className="container flex h-[72px] min-w-0 items-center gap-2 sm:gap-4">
          {/* الشعار الأصلي: أصغر قليلاً على الهاتف كي لا يزاحم الأزرار */}
          <Link href="/" className="flex shrink-0 items-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Logo width={132} priority className="sm:hidden" />
            <Logo width={168} priority className="hidden sm:inline-flex" />
          </Link>
          <PublicNav links={links} variant="desktop" />
          <div className="min-w-0 flex-1" />
          {showLevelPicker ? (
            <Suspense fallback={null}>
              <LevelPicker saved={saved} className="hidden min-[1720px]:inline-flex" />
            </Suspense>
          ) : null}
          {/* على الهاتف يُنقل مبدّل اللغة إلى السطر الثاني كي لا تخرج الترويسة عن عرض الشاشة */}
          <span className="hidden sm:inline-flex">
            <LocaleSwitcher />
          </span>
          {/* على الهاتف ينزل زر السمة إلى السطر الثاني ليتّسع المكان لزرّي الدخول والتسجيل */}
          <span className="hidden sm:inline-flex">
            <ThemeToggle />
          </span>
          {actor ? (
            <Button asChild>
              <Link href={homeFor(actor.role)}>{t('nav.dashboard')}</Link>
            </Button>
          ) : (
            // زرّان واضحان على كل الشاشات (قرار المالك 14 نوفمبر 2026): الدخول بإطار، وإنشاء الحساب ممتلئ
            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              <Button asChild variant="outline" size="sm" className="border-primary/40 px-3 font-semibold text-primary sm:h-10 sm:px-4">
                <Link href="/login">
                  <LogIn className="hidden size-4 sm:inline" />
                  <span className="sm:hidden">{t('nav.loginShort')}</span>
                  <span className="hidden sm:inline">{t('nav.login')}</span>
                </Link>
              </Button>
              <Button asChild size="sm" className="px-3 font-semibold sm:h-10 sm:px-4">
                <Link href="/register">
                  <UserPlus className="hidden size-4 sm:inline" />
                  <span className="sm:hidden">{t('nav.registerShort')}</span>
                  <span className="hidden sm:inline">{t('nav.register')}</span>
                </Link>
              </Button>
            </div>
          )}
        </div>
        <nav className="container flex items-center gap-1.5 overflow-x-auto pb-2.5 min-[1720px]:hidden" aria-label="أقسام المنصة">
          <span className="inline-flex shrink-0 items-center gap-1 sm:hidden">
            <LocaleSwitcher />
            <ThemeToggle />
          </span>
          {showLevelPicker ? (
            <Suspense fallback={null}>
              <LevelPicker saved={saved} className="shrink-0" />
            </Suspense>
          ) : null}
          <PublicNav links={links} variant="mobile" />
        </nav>
      </header>
      <main className="flex-1">{children}</main>
      <footer className="border-t bg-card py-10">
        <div className="container flex flex-col items-center justify-between gap-4 text-center text-xs text-muted-foreground sm:flex-row sm:text-start">
          <div className="flex flex-col items-center gap-2 sm:items-start">
            <Logo width={136} />
            <p className="font-heading text-sm font-semibold text-foreground">نفهم. نتقدّم. نتفوّق.</p>
            <p>
              © {new Date().getFullYear()} {t('app.name')} — {t('app.tagline')}
            </p>
            {/* هوية صاحب النشاط كما في الوثائق الرسمية — مطلوبة لتوثيق النشاط التجاري لدى Meta */}
            <p dir="ltr" className="leading-relaxed">
              Madrasa DZ — HAIGOUNE Oussama, auto-entrepreneur (Professeur en ligne)
              <br />
              Cité CADAT, Bou-Sâada 28001, M&apos;sila, Algérie —{' '}
              <a href="mailto:contact@madrasadz.com" className="hover:text-foreground">
                contact@madrasadz.com
              </a>
            </p>
          </div>
          <nav className="flex flex-wrap justify-center gap-4">
            {[...links, ...FOOTER_EXTRA.filter((l) => !publicHidden.includes(l.href)), ...legal].map((l) => (
              <Link key={l.href} href={l.href} className="hover:text-foreground">
                {l.label}
              </Link>
            ))}
          </nav>
        </div>
      </footer>
    </div>
  )
}
