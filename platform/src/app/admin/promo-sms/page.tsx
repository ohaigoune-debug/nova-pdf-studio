import { asc } from 'drizzle-orm'
import { PromoSmsPanel } from '@/components/domain/promo-sms-panel'
import { PageHeader } from '@/components/ui/misc'
import { requirePageActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { streams } from '@/server/db/schema'
import { bulkSmsStatus, smsAccountBalance } from '@/server/lib/sms'
import { getOptOut, listPromoCourses, listPromoWilayas, promoHistory } from '@/server/services/promo-sms.service'

export const dynamic = 'force-dynamic'

export default async function PromoSmsPage() {
  await requirePageActor('SUPER_ADMIN')
  const db = await getDb()
  const [bulk, cs, ss, optOut, balance, history, ws] = await Promise.all([
    bulkSmsStatus(db),
    listPromoCourses(db),
    db.select({ id: streams.id, name: streams.nameAr }).from(streams).orderBy(asc(streams.nameAr)),
    getOptOut(db),
    smsAccountBalance(db),
    promoHistory(db),
    listPromoWilayas(db)
  ])
  return (
    <div className="space-y-6">
      <PageHeader title="الرسائل الترويجية" description="رسالة لدورة أو شعبة أو ولاية أو كل التلاميذ أو رقم محدد: معاينة العدد والتكلفة والرصيد، تجربة على رقمك، ثم الإرسال بتأكيد." />
      <PromoSmsPanel bulk={bulk} courses={cs.map((c) => ({ id: c.id, title: `${c.title}${c.status === 'ARCHIVED' ? ' — مؤرشفة' : c.status === 'DRAFT' ? ' — مسودة' : ''} (${c.active} مشترك)` }))} streams={ss} wilayas={ws} optOutCount={optOut.length} balance={balance} history={{ ...history, rows: history.rows.map((r) => ({ ...r, at: r.at.toISOString() })) }} />
    </div>
  )
}
