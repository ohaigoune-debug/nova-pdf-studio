import { boolean, index, numeric, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { id } from './_common'
import { users } from './auth'
import { orders } from './store'

/** فحص توافق الجهاز قبل الدفع (الترحيل 0062): محاولة تشغيل الفيديو التجريبي المحمي، بنتيجتها وسببها، وربطها بالطلب اللاحق. */
export const deviceCompatChecks = pgTable(
  'device_compat_checks',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    uaHash: text('ua_hash').notNull(),
    userAgent: text('user_agent').notNull(),
    passed: boolean('passed').notNull(),
    reason: text('reason'),
    playSeconds: numeric('play_seconds', { precision: 6, scale: 1 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [index('device_compat_user_idx').on(t.userId, t.uaHash, t.createdAt), index('device_compat_order_idx').on(t.orderId)]
)
