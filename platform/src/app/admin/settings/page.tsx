import { AboutSettingsForm } from '@/components/domain/about-settings-form'
import { ChangePasswordCard } from '@/components/domain/change-password-card'
import { TelegramSettingsForm } from '@/components/delivery/ecotrack-forms'
import { CommercialSettingsForm } from '@/components/domain/commercial-settings-form'
import { StoreSmsSettings } from '@/components/domain/store-sms-settings'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { PageHeader } from '@/components/ui/misc'
import { t } from '@/i18n'
import { requirePageActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { listSettings } from '@/server/queries/admin-extras.queries'
import { getAboutSettings } from '@/server/services/about.service'
import { smsStatus } from '@/server/lib/sms'
import { telegramConfig } from '@/server/lib/telegram'
import { commercialSettings, commercialSettingsHistory } from '@/server/services/commercial-settings.service'
import { storePolicy } from '@/server/services/store.service'

export default async function AdminSettingsPage() {
  const actor = await requirePageActor('SUPER_ADMIN')
  const db = await getDb()
  const [settings, about, policy, sms, telegram, commercial, commercialHistory] = await Promise.all([listSettings(db, actor), getAboutSettings(db), storePolicy(db), smsStatus(db), telegramConfig(db), commercialSettings(db), commercialSettingsHistory(db, actor, 5)])
  const env: [string, string][] = [
    ['DATABASE_URL', (process.env.DATABASE_URL ?? 'pglite://./data/pglite').replace(/:\/\/.*@/, '://***@')],
    ['QR_TOKEN_TTL_SECONDS', process.env.QR_TOKEN_TTL_SECONDS ?? '60'],
    ['AI_PROVIDER', process.env.AI_PROVIDER ?? 'mock'],
    ['MAIL_PROVIDER', process.env.MAIL_PROVIDER ?? 'console'],
    ['SMS_PROVIDER', process.env.SMS_PROVIDER ?? 'console'],
    ['STORAGE_DRIVER', process.env.STORAGE_DRIVER ?? 'local'],
    ['JOBS_INLINE_WORKER', process.env.JOBS_INLINE_WORKER === '0' ? 'off' : 'on'],
    ['CRON_SECRET', process.env.CRON_SECRET ? 'set' : 'unset'],
    ['VAPID (Web Push)', process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY ? 'configured' : 'unset'],
    ['APP_URL', process.env.APP_URL ?? '—'],
    ['NODE_ENV', process.env.NODE_ENV ?? '—']
  ]
  return (
    <>
      <PageHeader title={t('admin.settingsTitle')} />
      <div className="mb-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t('about.title')}</CardTitle>
          </CardHeader>
          <CardContent>
            <AboutSettingsForm value={about} />
          </CardContent>
        </Card>
        <ChangePasswordCard />
      </div>
      <div className="mb-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card id="commercial">
          <CardHeader>
            <CardTitle>الإعدادات التجارية</CardTitle>
          </CardHeader>
          <CardContent>
            <CommercialSettingsForm value={commercial} history={commercialHistory} />
          </CardContent>
        </Card>
        <StoreSmsSettings policy={policy} sms={sms} />
        <Card>
          <CardHeader>
            <CardTitle>الرسائل الترويجية</CardTitle>
          </CardHeader>
          <CardContent>
            <a className="text-primary underline" href="/admin/promo-sms">فتح صفحة الرسائل الترويجية (التوكن والإرسال)</a>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>إشعارات تيليغرام</CardTitle>
          </CardHeader>
          <CardContent>
            <TelegramSettingsForm cfg={telegram} />
          </CardContent>
        </Card>
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>البيئة</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="space-y-2 text-sm">
              {env.map(([k, v]) => (
                <div key={k} className="flex min-w-0 justify-between gap-4 border-b py-1 last:border-0">
                  <dt className="shrink-0 font-mono text-xs">{k}</dt>
                  <dd className="min-w-0 truncate font-mono text-xs" dir="ltr">
                    {v}
                  </dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>إعدادات مخزّنة</CardTitle>
          </CardHeader>
          <CardContent>
            {settings.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('common.empty')}</p>
            ) : (
              <dl className="space-y-2 text-sm">
                {settings.map((s) => (
                  <div key={s.key} className="flex min-w-0 justify-between gap-4 border-b py-1 last:border-0">
                    <dt className="shrink-0 font-mono text-xs">{s.key}</dt>
                    <dd className="min-w-0 truncate font-mono text-xs" dir="ltr">
                      {typeof s.value === 'object' && s.value !== null && 'key' in s.value ? `{sealed · …${String((s.value as { hint?: string }).hint ?? '')}}` : JSON.stringify(s.value)}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  )
}
