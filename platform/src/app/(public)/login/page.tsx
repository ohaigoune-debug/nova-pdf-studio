import Link from 'next/link'
import { redirect } from 'next/navigation'
import { safeNextPath } from '@/server/lib/safe-next'
import { AuthCard } from '@/components/domain/auth-card'
import { getT } from '@/i18n/server'
import { getCurrentActor, homeFor } from '@/server/auth/current-user'
import { LoginForm } from './login-form'

export async function generateMetadata() {
  const { t: tt } = await getT()
  return { title: tt('auth.loginTitle') }
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; reset?: string }> }) {
  const { t, locale } = await getT()
  const actor = await getCurrentActor()
  if (actor) redirect(homeFor(actor.role))
  const { next, reset } = await searchParams
  return (
    <AuthCard
      locale={locale}
      title={t('auth.loginTitle')}
      subtitle={t('auth.loginSubtitle')}
      footer={
        <>
          {t('auth.noAccount')}{' '}
          {/* التلميذ الجديد القادم من رابط دورة (رسائل فيسبوك/إنستغرام) يعود إليها بعد إنشاء حسابه */}
          <Link href={safeNextPath(next) ? `/register?next=${encodeURIComponent(next!)}` : '/register'} className="font-bold text-primary hover:underline">
            {t('nav.register')}
          </Link>
        </>
      }
    >
      <LoginForm next={next} showDemo={process.env.NODE_ENV !== 'production'} resetDone={reset === '1'} />
    </AuthCard>
  )
}
