import { sql } from 'drizzle-orm'
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { id } from './_common'
import { students } from './students'

/**
 * بوابة Nova Agent (الترحيل 0066، 13 ديسمبر 2026).
 * رابط تحقق يرسله الموظف الرقمي في فيسبوك/إنستغرام؛ التلميذ يفتحه في المنصة وهو مسجّل الدخول ويؤكد،
 * فتُمنح «منحة» مدتها 30 دقيقة مربوطة بتلك المحادثة وحدها. لا رمز OTP في الدردشة أبدًا.
 */
export const agentVerifyTokens = pgTable(
  'agent_verify_tokens',
  {
    id: id(),
    tokenHash: text('token_hash').notNull().unique(),
    conversationRef: text('conversation_ref').notNull(),
    channel: text('channel').notNull(),
    status: text('status').notNull().default('PENDING'),
    studentId: uuid('student_id').references(() => students.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    grantedAt: timestamp('granted_at', { withTimezone: true }),
    grantExpiresAt: timestamp('grant_expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [
    check('agent_verify_tokens_status_check', sql`${t.status} IN ('PENDING', 'GRANTED', 'EXPIRED', 'REVOKED')`),
    check('agent_verify_tokens_channel_check', sql`${t.channel} IN ('facebook', 'instagram', 'platform')`),
    index('agent_verify_tokens_conv_idx').on(t.conversationRef, t.status)
  ]
)

/** nonces الطلبات الموقّعة من Nova Agent (منع إعادة الإرسال)؛ تُحذف بعد 10 دقائق */
export const agentRequestNonces = pgTable(
  'agent_request_nonces',
  {
    nonce: text('nonce').primaryKey(),
    seenAt: timestamp('seen_at', { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [index('agent_request_nonces_seen_idx').on(t.seenAt)]
)
