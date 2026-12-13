/**
 * استقبال أحداث Meta وحفظها مرة واحدة (idempotent) ثم إدراج مهمة رد في الطابور.
 * الاستقبال سريع ولا يستدعي أي نموذج: الرد يتم في العامل (worker) — تعطّل المحرك لا يضيّع الرسالة.
 */
import type { Db } from './db/index.js'
import type { InboundEvent } from './meta/webhook.js'

export async function upsertConversation(db: Db, channel: string, pageId: string, userId: string): Promise<string> {
  const r = await db.query<{ id: string }>(
    `INSERT INTO conversations (channel, page_id, external_user_id) VALUES ($1,$2,$3)
     ON CONFLICT (channel, page_id, external_user_id) DO UPDATE SET updated_at=now() RETURNING id`,
    [channel, pageId, userId]
  )
  return r.rows[0]!.id
}

export async function ingestEvents(db: Db, events: InboundEvent[]): Promise<{ stored: number; duplicates: number }> {
  let stored = 0
  let duplicates = 0
  for (const e of events) {
    const ins = await db.query(`INSERT INTO inbound_events (idempotency_key, source, payload) VALUES ($1,'meta',$2) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`, [e.idempotencyKey, JSON.stringify(e)])
    if (!ins.rows.length) {
      duplicates++
      continue
    }
    stored++
    if (e.kind === 'message') {
      const conv = await upsertConversation(db, e.channel, e.pageOrIgId, e.senderId)
      await db.query(`INSERT INTO messages (conversation_id, direction, author, idempotency_key, text, attachments, created_at) VALUES ($1,'in','user',$2,$3,$4,$5) ON CONFLICT (idempotency_key) DO NOTHING`, [conv, e.idempotencyKey, e.text, JSON.stringify(e.attachments), e.at])
      await db.query(`UPDATE conversations SET last_user_message_at=$2, updated_at=now() WHERE id=$1`, [conv, e.at])
      await db.query(`INSERT INTO jobs (type, payload) VALUES ('reply', $1)`, [JSON.stringify({ conversationId: conv, idempotencyKey: e.idempotencyKey })])
    } else if (e.kind === 'human_echo') {
      // موظف ردّ من Meta Business Suite ⇒ الروبوت يصمت في هذه المحادثة
      const conv = await upsertConversation(db, e.channel, e.pageOrIgId, e.userId)
      await db.query(`UPDATE conversations SET human_took_over_at=$2, awaiting_claude_since=NULL, updated_at=now() WHERE id=$1`, [conv, e.at])
    } else {
      await db.query(`INSERT INTO comments (channel, page_id, external_comment_id, post_id, from_external_id, text) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (external_comment_id) DO NOTHING`, [e.channel, e.pageOrIgId, e.commentId, e.postId, e.fromId, e.text])
    }
    await db.query(`UPDATE inbound_events SET processed_at=now() WHERE idempotency_key=$1`, [e.idempotencyKey])
  }
  return { stored, duplicates }
}
