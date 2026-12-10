import { index, pgTable, timestamp, unique, uuid } from 'drizzle-orm/pg-core'
import { id } from './_common'
import { users } from './auth'
import { content } from './content'

/** مفضلة التلميذ (الترحيل 0065، 10 ديسمبر 2026): القلب على الدرس أو الملف، ويظهر في باب «المفضلة» بصفحة الدورة */
export const lessonFavorites = pgTable(
  'lesson_favorites',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    contentId: uuid('content_id')
      .notNull()
      .references(() => content.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [unique('lesson_favorites_user_content_uq').on(t.userId, t.contentId), index('lesson_favorites_user_idx').on(t.userId, t.createdAt)]
)
