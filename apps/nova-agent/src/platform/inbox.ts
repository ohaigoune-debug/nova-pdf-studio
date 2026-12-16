/**
 * تبويب «المنصة» (16 ديسمبر 2026): يسحب كل دقيقة من المنصة ما يحتاج تدخّل المدير.
 *
 *   - تذاكر الدعم والشكاوى ⇒ محادثة لكل تذكرة (page_id='ticket'، المعرّف = رقم التذكرة في المنصة)
 *   - مكالمات مركز الاتصال ورسائلها الصوتية ⇒ محادثة لكل رقم هاتف (page_id='voicemail')
 *
 * هذه المحادثات للمدير وحده: لا رد آلي ولا مسودة Qwen ولا إشراف Claude (auto_reply_paused دائمًا).
 * ردّ المدير يمرّ بالصادر ⇒ sendPlatform (الرد على التذكرة في المنصة، أو إغلاق الرسالة الصوتية بملاحظة).
 */
import type { Db } from '../db/index.js'
import { notifyAdmin } from '../notify/apns.js'
import type { PlatformClient } from './client.js'

export type TicketEvent = {
  type: 'ticket_message'
  id: string
  at: string
  ticketId: string
  ticketNumber: number
  kindAr: string
  subject: string
  sensitive: boolean
  from: 'student' | 'staff' | 'ai'
  authorName: string | null
  isFirst: boolean
  text: string | null
  hasFile: boolean
}
export type VoicemailEvent = {
  type: 'voicemail'
  id: string
  at: string
  phone: string
  simSlot: number | null
  choice: string | null
  durationSec: number | null
  hasRecording: boolean
  customerName: string | null
  orderNumber: string | null
}
export type InboxEvent = TicketEvent | VoicemailEvent

const CURSOR_KEY = 'platform.inbox.cursor'
const REF = 'nova-owner-inbox'

const dur = (s: number | null) => (s == null ? '' : ` (${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')})`)

async function conversation(db: Db, pageId: 'ticket' | 'voicemail', ref: string, name: string): Promise<string> {
  const r = await db.query<{ id: string }>(
    `INSERT INTO conversations (channel, page_id, external_user_id, display_name, auto_reply_paused) VALUES ('platform',$1,$2,$3,true)
     ON CONFLICT (channel, page_id, external_user_id) DO UPDATE SET display_name=EXCLUDED.display_name, auto_reply_paused=true, updated_at=now() RETURNING id`,
    [pageId, ref, name.slice(0, 120)]
  )
  return r.rows[0]!.id
}

/** يدرج الرسالة مرة واحدة؛ false إن سبق إدراجها */
async function insertMessage(db: Db, convId: string, key: string, dir: 'in' | 'out', author: 'user' | 'staff' | 'bot', text: string, at: string, attachments: unknown[] = [], externalId: string | null = null): Promise<boolean> {
  const r = await db.query(
    `INSERT INTO messages (conversation_id, direction, author, idempotency_key, external_id, text, attachments, provider, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'platform',$8) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
    [convId, dir, author, key, externalId, text, JSON.stringify(attachments), new Date(at)]
  )
  return r.rows.length > 0
}

async function needsHuman(db: Db, convId: string, reason: string, at: string) {
  await db.query(`UPDATE conversations SET needs_human=true, needs_human_reason=$2, status='waiting_human', last_user_message_at=$3, updated_at=now() WHERE id=$1`, [convId, reason, new Date(at)])
  void notifyAdmin({ kind: 'human', title: reason, body: reason, dedupeKey: `conv:${convId}` }).catch(() => {})
}

export function ticketText(e: TicketEvent): string {
  const head = `🎫 تذكرة #${e.ticketNumber} · ${e.kindAr} · ${e.subject}`
  if (e.sensitive) return `${e.isFirst ? head + '\n\n' : ''}🔒 شكوى حساسة: نصها لا يخرج من المنصة. افتحها في لوحة الدعم.`
  const body = `${e.text ?? ''}${e.hasFile ? '\n📎 (مرفق في المنصة)' : ''}`.trim()
  return e.isFirst ? `${head}\n\n${body}` : body
}

export function voicemailText(e: VoicemailEvent): string {
  const who = [e.customerName, e.orderNumber ? `الطلب ${e.orderNumber}` : null].filter(Boolean).join(' · ')
  const lines = [e.hasRecording ? `🎙 رسالة صوتية${dur(e.durationSec)}` : '📞 مكالمة واردة دون رسالة صوتية', `الرقم: ${e.phone}${e.simSlot ? ` · الشريحة ${e.simSlot}` : ''}`]
  if (who) lines.push(who)
  if (e.choice) lines.push(`اختار في القائمة: ${e.choice}`)
  return lines.join('\n')
}

async function applyEvent(db: Db, e: InboxEvent): Promise<boolean> {
  if (e.type === 'ticket_message') {
    const conv = await conversation(db, 'ticket', e.ticketId, `تذكرة #${e.ticketNumber} · ${e.authorName && e.from === 'student' ? e.authorName : e.subject}`)
    if (e.from === 'student') {
      const added = await insertMessage(db, conv, `platform:tmsg:${e.id}`, 'in', 'user', ticketText(e), e.at)
      if (added) await needsHuman(db, conv, e.isFirst ? `تذكرة جديدة #${e.ticketNumber} في المنصة` : `رد جديد على التذكرة #${e.ticketNumber}`, e.at)
      return added
    }
    // رد موظف أو المساعد الذكي في المنصة: يظهر في الخيط؛ وردّ أُرسل من Nova نفسه لا يُكرَّر
    const mine = await db.query(`SELECT 1 FROM messages WHERE conversation_id=$1 AND external_id=$2`, [conv, e.id])
    if (mine.rows.length) return false
    const added = await insertMessage(db, conv, `platform:tmsg:${e.id}`, 'out', e.from === 'ai' ? 'bot' : 'staff', ticketText(e), e.at, [], e.id)
    // أُجيب عليها من المنصة مباشرة ⇒ لم تعد تنتظر المدير
    if (added && e.from === 'staff') await db.query(`UPDATE conversations SET needs_human=false, needs_human_reason=NULL, status='open', updated_at=now() WHERE id=$1`, [conv])
    return added
  }
  const conv = await conversation(db, 'voicemail', e.phone, `📞 ${e.customerName ?? e.phone}`)
  const att = e.hasRecording ? [{ type: 'audio', source: 'platform_voicemail', id: e.id }] : []
  const added = await insertMessage(db, conv, `platform:call:${e.id}`, 'in', 'user', voicemailText(e), e.at, att, e.id)
  if (added) await needsHuman(db, conv, e.hasRecording ? `رسالة صوتية جديدة من ${e.phone}` : `مكالمة واردة من ${e.phone}`, e.at)
  return added
}

/** دورة سحب واحدة؛ تعيد عدد الجديد */
export async function pullPlatformInbox(db: Db, platform: PlatformClient): Promise<{ added: number }> {
  const cur = (await db.query<{ value: unknown }>(`SELECT value FROM settings WHERE key=$1`, [CURSOR_KEY])).rows[0]?.value
  const since = typeof cur === 'string' ? cur : undefined
  const data = (await platform.call('list_owner_inbox', REF, since ? { since } : {}, 'platform')) as { events?: InboxEvent[] }
  const events = data.events ?? []
  let added = 0
  let last = since
  for (const e of events) {
    if (await applyEvent(db, e)) added++
    if (!last || e.at > last) last = e.at
  }
  // المؤشر يتقدم بآخر حدث فقط (لا بساعة المنصة) كي لا يضيع حدث كُتب أثناء السحب
  if (last && last !== since) await db.query(`INSERT INTO settings (key, value, updated_by) VALUES ($1,$2,'platform-inbox') ON CONFLICT (key) DO UPDATE SET value=$2, updated_at=now()`, [CURSOR_KEY, JSON.stringify(last)])
  return { added }
}

/** ردّ المدير على محادثة من المنصة (يُستدعى من المرسل) */
export async function sendPlatform(db: Db, platform: PlatformClient, conv: { page_id: string; external_user_id: string }, text: string, outboxKey: string): Promise<string | undefined> {
  if (conv.page_id === 'ticket') {
    const r = (await platform.call('reply_support_ticket', REF, { ticketId: conv.external_user_id, text }, 'platform')) as { id?: string }
    if (r.id) await db.query(`UPDATE messages SET external_id=$2 WHERE idempotency_key=$1`, [outboxKey, r.id])
    return r.id
  }
  if (conv.page_id === 'voicemail') {
    // الرد هنا ملاحظة معالجة: تُغلق كل رسائل هذا الرقم المفتوحة في صفحة مركز الاتصال
    const open = (await db.query<{ external_id: string }>(`SELECT m.external_id FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.channel='platform' AND c.page_id='voicemail' AND c.external_user_id=$1 AND m.direction='in' AND m.external_id IS NOT NULL AND NOT coalesce((m.attachments->0->>'resolved')::boolean, false)`, [conv.external_user_id])).rows
    for (const o of open) {
      try {
        await platform.call('resolve_voicemail', REF, { id: o.external_id, note: text.slice(0, 500) }, 'platform')
      } catch (e) {
        if ((e as { code?: string }).code !== 'NOT_FOUND') throw e // أُغلقت من المنصة من قبل
      }
      await db.query(`UPDATE messages SET attachments = CASE WHEN jsonb_array_length(attachments) > 0 THEN jsonb_set(attachments, '{0,resolved}', 'true') ELSE '[{"resolved":true}]'::jsonb END WHERE external_id=$1 AND direction='in'`, [o.external_id])
    }
    return `resolved:${open.length}`
  }
  throw new Error('UNKNOWN_PLATFORM_CONVERSATION')
}

/** تسجيل الرسالة الصوتية لتطبيق المدير */
export async function voicemailAudio(platform: PlatformClient, inboundId: string): Promise<{ mime: string; bytes: Buffer }> {
  const r = (await platform.call('get_voicemail_audio', REF, { id: inboundId }, 'platform')) as { mime: string; base64: string }
  return { mime: r.mime, bytes: Buffer.from(r.base64, 'base64') }
}
