import { asc } from 'drizzle-orm'
import { PromoSmsPanel } from '@/components/domain/promo-sms-panel'
import { PageHeader } from '@/components/ui/misc'
import { requirePageActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { courses, streams } from '@/server/db/schema'
import { bulkSmsStatus } from '@/server/lib/sms'
import { getOptOut } from '@/server/services/promo-sms.service'

export const dynamic = 'force-dynamic'

export default async function PromoSmsPage() {
  await requirePageActor('SUPER_ADMIN')
  const db = await getDb()
  const [bulk, cs, ss, optOut] = await Promise.all([
    bulkSmsStatus(db),
    db.select({ id: courses.id, title: courses.title }).from(courses).orderBy(asc(courses.title)),
    db.select({ id: streams.id, name: streams.nameAr }).from(streams).orderBy(asc(streams.nameAr)),
    getOptOut(db)
  ])
  return (
    <div className="space-y-6">
      <PageHeader title="الرسائل الترويجية" description="رسالة واحدة لمشتركي المنصة عبر مسار Bulk: معاينة العدد، تجربة على رقمك، ثم الإرسال بتأكيد." />
      <PromoSmsPanel bulk={bulk} courses={cs} streams={ss} optOutCount={optOut.length} />
    </div>
  )
}
