import { cookies } from 'next/headers'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { safeNextPath } from '@/server/lib/safe-next'
import { AuthCard } from '@/components/domain/auth-card'
import { getT } from '@/i18n/server'
import { getCurrentActor, homeFor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { listLevels, listStreams, listWilayas, streamsByLevel } from '@/server/services/reference.service'
import { LANDING_COOKIE, attributionFromCookie } from '@/server/services/landing.service'
import { RegisterForm } from './register-form'

export async function generateMetadata() {
  const { t: tt } = await getT()
  return { title: tt('auth.registerTitle') }
}
export const dynamic = 'force-dynamic'

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ ref?: string; from?: string; next?: string }> }) {
  const { t, locale } = await getT()
  const actor = await getCurrentActor()
  if (actor) redirect(homeFor(actor.role))
  const db = await getDb()
  const [wilayas, levels, streams, levelStreams] = await Promise.all([listWilayas(db), listLevels(db), listStreams(db), streamsByLevel(db)])
  const sp = await searchParams
  const jar = await cookies()
  // قرار المالك (11 ديسمبر 2026): لا خانة «كود المسوّق» في التسجيل — المسوّق رابط خاص (/r/…)
  // يحفظه في كعكة، ويُنسب التلميذ إليه تلقائيًّا عند إنشاء الحساب (auth.actions)
  // زائر من صفحة هبوط (إعلان): تسجيل دون كلمة سر ولا بريد، ثم استمارة الطلب مباشرة (18 نوفمبر 2026)
  const fromAd = sp.from === 'go' || Boolean(await attributionFromCookie(db, jar.get(LANDING_COOKIE)?.value).catch(() => null))
  return (
    <AuthCard
      locale={locale}
      title={fromAd ? 'سجّل في دقيقة' : t('auth.registerTitle')}
      subtitle={fromAd ? 'دون كلمة سر: نؤكّد رقمك برسالة قصيرة، ثم تكمل طلب دورتك مباشرة.' : t('auth.registerSubtitle')}
      footer={
        <>
          {t('auth.haveAccount')}{' '}
          <Link href={safeNextPath(sp.next) ? `/login?next=${encodeURIComponent(sp.next!)}` : '/login'} className="font-bold text-primary hover:underline">
            {t('nav.login')}
          </Link>
          <span className="mt-2 block text-xs">
            مدرسة أو مكتبة أو صاحب صفحة؟{' '}
            <Link href="/partners" className="font-semibold text-primary hover:underline">
              كن شريكًا
            </Link>
          </span>
        </>
      }
    >
      <RegisterForm
        wilayas={wilayas.map((w) => ({ id: w.id, name: `${w.code} — ${w.nameAr}` }))}
        levels={levels.map((l) => ({ id: l.id, name: l.nameAr, secondary: /AS$/i.test(l.code), streamIds: levelStreams.get(l.id) ?? [] }))}
        streams={streams.map((s) => ({ id: s.id, name: s.nameAr }))}
        passwordless={fromAd}
        next={safeNextPath(sp.next) ?? undefined}
      />
    </AuthCard>
  )
}
