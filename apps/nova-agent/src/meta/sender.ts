/**
 * المرسل: يأخذ ما في outbox ويرسله إلى Meta Graph API برمز الصفحة المشفّر.
 *   - رسالة فيسبوك/إنستغرام ⇒ POST /me/messages (messaging_type=RESPONSE)
 *   - رد على تعليق ⇒ فيسبوك POST /{comment}/comments ، إنستغرام POST /{comment}/replies
 * لا يطبع الرموز أبدًا. الأخطاء الدائمة (رمز غير صالح، خارج نافذة 24 ساعة، صلاحية ناقصة) ⇒ failed مباشرة.
 * المؤقتة ⇒ إعادة محاولة بتأخير متزايد حتى 5 مرات. أي رد أقدم من 24 ساعة لا يُرسل (نافذة Meta).
 */
import type { PlatformClient } from '../platform/client.js'
import { sendPlatform } from '../platform/inbox.js'
import type { Db } from '../db/index.js'
import { tokenFor } from './tokens.js'

export interface SenderDeps {
  db: Db
  key: Buffer | null
  /** محادثات تبويب «المنصة»: الرد يُكتب في المنصة لا في Meta */
  platform?: PlatformClient
  graphVersion?: string
  fetchImpl?: typeof fetch
  now?: () => Date
}

const MAX_ATTEMPTS = 5
const LIMIT = { facebook: 2000, instagram: 1000 } as Record<string, number>

/** يقسم النص الطويل على حدود الأسطر/الجمل */
export function splitText(text: string, max: number): string[] {
  const out: string[] = []
  let rest = text.trim()
  while (rest.length > max) {
    let cut = Math.max(rest.lastIndexOf('\n', max), rest.lastIndexOf('. ', max), rest.lastIndexOf('، ', max))
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max)
    if (cut <= 0) cut = max
    out.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) out.push(rest)
  return out
}

class GraphError extends Error {
  constructor(message: string, readonly permanent: boolean) {
    super(message)
  }
}

/** رموز أخطاء Graph التي لا تفيد إعادة المحاولة معها */
const PERMANENT_CODES = new Set([10, 100, 190, 200, 230, 551, 613_000])
const PERMANENT_SUBCODES = new Set([2018278, 2018108, 2018001, 2534022, 1545041])

async function graph(deps: SenderDeps, path: string, token: string, body: unknown): Promise<{ id?: string; message_id?: string }> {
  const f = deps.fetchImpl ?? fetch
  const res = await f(`https://graph.facebook.com/${deps.graphVersion ?? 'v23.0'}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000)
  })
  const json = (await res.json().catch(() => ({}))) as { id?: string; message_id?: string; error?: { message?: string; code?: number; error_subcode?: number } }
  if (res.ok && !json.error) return json
  const e = json.error ?? {}
  const msg = `HTTP ${res.status} code=${e.code ?? '?'}/${e.error_subcode ?? '-'}: ${(e.message ?? '').slice(0, 160)}`
  const permanent = (e.code !== undefined && PERMANENT_CODES.has(e.code)) || (e.error_subcode !== undefined && PERMANENT_SUBCODES.has(e.error_subcode)) || res.status === 400 || res.status === 403
  throw new GraphError(msg, permanent && res.status !== 429)
}

type Row = { id: string; idempotency_key: string; conversation_id: string | null; kind: 'message' | 'comment_reply'; payload: any; attempts: number; created_at: Date }

async function sendOne(deps: SenderDeps, row: Row): Promise<string | undefined> {
  const { db } = deps
  const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload
  const text = String(payload.text ?? '').trim()
  if (!text) throw new GraphError('EMPTY_TEXT', true)

  if (row.kind === 'message') {
    const c = (await db.query<{ channel: string; page_id: string; external_user_id: string }>(`SELECT channel, page_id, external_user_id FROM conversations WHERE id=$1`, [row.conversation_id])).rows[0]
    if (!c) throw new GraphError('NO_CONVERSATION', true)
    if (c.channel === 'platform') {
      if (!deps.platform) throw new GraphError('PLATFORM_CHANNEL', true)
      try {
        return await sendPlatform(db, deps.platform, c, text, row.idempotency_key)
      } catch (e) {
        const code = (e as { code?: string; status?: number }).code
        const status = (e as { status?: number }).status ?? 0
        throw new GraphError(`PLATFORM ${status}: ${code ?? (e as Error).message}`, status >= 400 && status < 500 && status !== 429)
      }
    }
  }
  if (!deps.key) throw new GraphError('TOKEN_ENCRYPTION_KEY غير مضبوط', false)

  if (row.kind === 'message') {
    const c = (await db.query<{ channel: string; page_id: string; external_user_id: string }>(`SELECT channel, page_id, external_user_id FROM conversations WHERE id=$1`, [row.conversation_id])).rows[0]
    if (!c) throw new GraphError('NO_CONVERSATION', true)
    const token = await tokenFor(db, deps.key, c.channel, c.page_id)
    if (!token) throw new GraphError(`NO_PAGE_TOKEN ${c.channel}:${c.page_id}`, false)
    let last: string | undefined
    for (const part of splitText(text, LIMIT[c.channel] ?? 1000)) {
      const r = await graph(deps, 'me/messages', token, { recipient: { id: c.external_user_id }, messaging_type: 'RESPONSE', message: { text: part } })
      last = r.message_id ?? r.id ?? last
    }
    return last
  }

  const commentId = String(payload.commentId ?? '')
  const cm = (await db.query<{ channel: string; page_id: string }>(`SELECT channel, page_id FROM comments WHERE external_comment_id=$1`, [commentId])).rows[0]
  if (!cm) throw new GraphError('NO_COMMENT', true)
  const token = await tokenFor(db, deps.key, cm.channel, cm.page_id)
  if (!token) throw new GraphError(`NO_PAGE_TOKEN ${cm.channel}:${cm.page_id}`, false)
  const r = await graph(deps, cm.channel === 'instagram' ? `${commentId}/replies` : `${commentId}/comments`, token, { message: text.slice(0, 2000) })
  await db.query(`UPDATE comments SET replied=true, reply_external_id=$2, status='replied', handled_at=now() WHERE external_comment_id=$1`, [commentId, r.id ?? null])
  return r.id
}

/** يرسل دفعة من الصادر؛ يعيد عدد ما عولج */
export async function sendPending(deps: SenderDeps, batch = 20): Promise<{ sent: number; failed: number; retried: number }> {
  const { db } = deps
  const now = deps.now?.() ?? new Date()
  const stats = { sent: 0, failed: 0, retried: 0 }
  // نافذة 24 ساعة: لا نرسل ردًّا قديمًا (مثلًا تراكم قبل إضافة رمز الصفحة)
  await db.query(`UPDATE outbox SET status='failed', last_error='EXPIRED_24H' WHERE status='pending' AND created_at < $1::timestamptz - interval '23 hours'`, [now])
  // ردّ على تعليق لم يُرسل نهائيًا: يظهر «فشل» في التعليق بدل أن يبقى «في الإرسال» إلى الأبد
  await db.query(`UPDATE comments SET status='failed' WHERE status='queued' AND external_comment_id IN (SELECT payload->>'commentId' FROM outbox WHERE kind='comment_reply' AND status='failed')`)
  const rows = (
    await db.query<Row>(
      `SELECT id, idempotency_key, conversation_id, kind, payload, attempts, created_at FROM outbox
       WHERE status='pending' AND (last_attempt_at IS NULL OR last_attempt_at < $1::timestamptz - (least(600, 10 * power(2, attempts)) || ' seconds')::interval)
       ORDER BY created_at LIMIT $2`,
      [now, batch]
    )
  ).rows
  for (const row of rows) {
    try {
      const externalId = await sendOne(deps, row)
      await db.query(`UPDATE outbox SET status='sent', sent_at=$2, external_id=$3, attempts=attempts+1, last_attempt_at=$2, last_error=NULL WHERE id=$1`, [row.id, now, externalId ?? null])
      await db.query(`UPDATE messages SET external_id=$2 WHERE idempotency_key=$1`, [row.idempotency_key, externalId ?? null])
      stats.sent++
    } catch (e) {
      const err = e as Error
      const permanent = e instanceof GraphError && e.permanent
      const noToken = err.message.startsWith('NO_PAGE_TOKEN') || err.message.startsWith('TOKEN_ENCRYPTION_KEY')
      // غياب الرمز لا يستهلك المحاولات: يُرسل فور إضافته (ما دام داخل 24 ساعة)
      const attempts = noToken ? row.attempts : row.attempts + 1
      const dead = permanent || attempts >= MAX_ATTEMPTS
      await db.query(`UPDATE outbox SET status=$2, attempts=$3, last_attempt_at=$4, last_error=$5 WHERE id=$1`, [row.id, dead ? 'failed' : 'pending', attempts, now, err.message.slice(0, 300)])
      if (dead && row.kind === 'comment_reply') {
        const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload
        await db.query(`UPDATE comments SET status='failed' WHERE external_comment_id=$1 AND status='queued'`, [String(payload?.commentId ?? '')])
      }
      if (dead) stats.failed++
      else stats.retried++
    }
  }
  return stats
}

export async function outboxStatus(db: Db) {
  const rows = (await db.query<{ status: string; n: number }>(`SELECT status, count(*)::int n FROM outbox GROUP BY status`)).rows
  const lastError = (await db.query<{ last_error: string | null }>(`SELECT last_error FROM outbox WHERE last_error IS NOT NULL ORDER BY coalesce(last_attempt_at, created_at) DESC LIMIT 1`)).rows[0]?.last_error ?? null
  const by = Object.fromEntries(rows.map((r) => [r.status, r.n])) as Record<string, number>
  return { pending: by.pending ?? 0, sent: by.sent ?? 0, failed: by.failed ?? 0, lastError }
}
