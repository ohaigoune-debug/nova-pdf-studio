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

/**
 * هل هذا التعليق هو ردّنا نحن؟ (webhook.ts يستبعد ما كتبته الصفحة بمعرّفها؛ هذا حزام ثانٍ
 * لحالات يختلف فيها المعرّف، كإنستغرام بتسجيل الدخول الموحّد.)
 *  - معرّفه هو معرّف ردّ أرسلناه؛ أو
 *  - ردّ على تعليق أجبنا عنه (أو ننتظر إرسال جوابه) ونصّه هو نصّ جوابنا.
 */
async function isOurOwnReply(db: Db, commentId: string, parentId: string | null, text: string): Promise<boolean> {
  const byId = await db.query(`SELECT 1 FROM comments WHERE reply_external_id=$1 LIMIT 1`, [commentId])
  if (byId.rows.length) return true
  if (!parentId) return false
  const byText = await db.query(`SELECT 1 FROM comments WHERE external_comment_id=$1 AND status IN ('queued','replied') AND trim(reply_text)=trim($2) LIMIT 1`, [parentId, text])
  return byText.rows.length > 0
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
      // ردّنا نحن يعود إلينا من Meta كتعليق جديد: لا يُخزَّن كتعليق ينتظر ردًّا (وإلا ردّ الوكيل على نفسه)
      if (!(await isOurOwnReply(db, e.commentId, e.parentId ?? null, e.text))) {
        // وقت Meta يُحفظ للعرض فقط إن كان معقولًا؛ الترتيب والنافذة الزمنية على وقت الاستقبال (created_at)
        const t = e.at.getTime()
        const at = Number.isFinite(t) && t > 0 && t < Date.now() + 86_400_000 ? e.at : null
        await db.query(
          `INSERT INTO comments (channel, page_id, external_comment_id, post_id, parent_id, from_external_id, from_name, text, commented_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (external_comment_id) DO NOTHING`,
          [e.channel, e.pageOrIgId, e.commentId, e.postId, e.parentId ?? null, e.fromId, e.fromName ?? null, e.text, at]
        )
      }
    }
    await db.query(`UPDATE inbound_events SET processed_at=now() WHERE idempotency_key=$1`, [e.idempotencyKey])
  }
  return { stored, duplicates }
}
