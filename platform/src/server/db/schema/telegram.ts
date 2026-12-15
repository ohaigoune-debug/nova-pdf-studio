import { sql } from 'drizzle-orm'
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { users } from './auth'

/**
 * ربط حساب المنصة ببوت تليغرام (الترحيل 0068، 15 ديسمبر 2026).
 * زر «اربط تليغرام» في حساب التلميذ يُنشئ رمزًا لمرة واحدة (15 دقيقة) يفتح البوت بـ /start <الرمز>.
 * طريقة ثانية: يشارك التلميذ رقمه في تليغرام فيُطابَق برقمه في المنصة.
 * Nova Agent (البوت) لا يعرف إلا chat_id: الربط وحالته هنا في المنصة.
 */
export const telegramLinkCodes = pgTable(
  'telegram_link_codes',
  {
    codeHash: text('code_hash').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [index('telegram_link_codes_user_idx').on(t.userId)]
)

export const telegramLinks = pgTable(
  'telegram_links',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    tgUserId: text('tg_user_id').notNull().unique(),
    chatId: text('chat_id').notNull(),
    method: text('method').notNull(),
    linkedAt: timestamp('linked_at', { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [check('telegram_links_method_check', sql`${t.method} IN ('button', 'phone')`)]
)
