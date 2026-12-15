/**
 * بوت تليغرام لمنصة مدرسة (15 ديسمبر 2026).
 *
 * المهمة: ربط حساب التلميذ في المنصة بتليغرام، ثم إيصال الإعلانات إليه (مواعيد الحصص، تنبيهات).
 *   /start <رمز>  ⇐ زر «اربط تليغرام» في حساب المنصة (رمز لمرة واحدة، 15 دقيقة)
 *   /start وحده   ⇐ زر «📱 مشاركة رقمي»: يُطابق برقمه في المنصة (رقمه هو فقط: contact.user_id = from.id)
 *   /stop أو حظر البوت ⇐ فكّ الربط
 * الربط نفسه محفوظ في المنصة (البوابة الموقّعة)؛ هنا نسخة محلية من المحادثات للإرسال فقط.
 * لا يُذكر «توقف المنصة» في أي رسالة للتلميذ (قرار المالك): التنبيهات فقط.
 */
import { timingSafeEqual } from 'node:crypto'
import type { Db } from '../db/index.js'
import type { FetchLike } from '../ai/types.js'
import { PlatformError, type PlatformClient } from '../platform/client.js'

export interface TgDeps {
  db: Db
  platform: PlatformClient
  token: string
  fetchImpl?: FetchLike
}

export const SHARE_PHONE = '📱 مشاركة رقمي'
const SITE = 'madrasadz.com'

export const MSG = {
  linked: (name: string, courses: string[]) =>
    `✅ تم ربط حسابك${name ? ` يا ${name}` : ''}${courses.length ? `، دورتك: ${courses.join('، ')}` : ''}.\nستصلك هنا مواعيد الحصص المباشرة والتنبيهات المهمة 🔔`,
  welcome: `أهلًا بك في بوت منصة مدرسة 🌷\nلتصلك مواعيد الحصص المباشرة والتنبيهات المهمة، اربط حسابك:\n• اضغط زر «${SHARE_PHONE}» في الأسفل (إن كان رقمك في تليغرام هو رقمك في المنصة)،\n• أو ادخل حسابك في ${SITE} واضغط «اربط تليغرام».`,
  codeExpired: `انتهت صلاحية رابط الربط ⏳\nادخل حسابك في ${SITE} واضغط «اربط تليغرام» من جديد.`,
  notOwnPhone: `شارك رقمك أنت بالزر «${SHARE_PHONE}» 🙏`,
  noMatch: `لم نجد حسابًا في المنصة بهذا الرقم.\nادخل حسابك في ${SITE} واضغط «اربط تليغرام»، فيُربط حسابك مباشرة.`,
  stopped: 'تم إيقاف التنبيهات. لإعادة الربط اكتب /start',
  info: `هذا البوت مخصّص لتنبيهات منصة مدرسة 🔔\nلأي سؤال راسلنا على صفحة الأستاذ حيقون أسامة في فيسبوك، أو من «الدعم» في ${SITE}.`,
  error: 'حدث خلل مؤقت، أعد المحاولة بعد قليل 🙏'
}

export function checkSecret(given: string | undefined, expected: string): boolean {
  if (!expected || expected.length < 16 || !given) return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** نداء Bot API. يعيد {ok, result, error_code, description, parameters} كما هي */
export async function tgCall(deps: Pick<TgDeps, 'token' | 'fetchImpl'>, method: string, body: Record<string, unknown>) {
  const f = deps.fetchImpl ?? fetch
  const res = await f(`https://api.telegram.org/bot${deps.token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return (await res.json().catch(() => ({ ok: false, error_code: res.status, description: 'bad_json' }))) as { ok: boolean; result?: unknown; error_code?: number; description?: string; parameters?: { retry_after?: number } }
}

const say = (deps: TgDeps, chatId: string, text: string, extra: Record<string, unknown> = {}) => tgCall(deps, 'sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...extra })
const removeKb = { reply_markup: { remove_keyboard: true } }
const phoneKb = { reply_markup: { keyboard: [[{ text: SHARE_PHONE, request_contact: true }]], resize_keyboard: true, one_time_keyboard: true } }

async function remember(db: Db, chatId: string, tgUserId: string, linked: boolean) {
  await db.query(
    `INSERT INTO tg_chats (chat_id, tg_user_id, linked, updated_at) VALUES ($1,$2,$3,now())
     ON CONFLICT (chat_id) DO UPDATE SET tg_user_id=$2, linked=$3, updated_at=now()`,
    [chatId, tgUserId, linked]
  )
}

async function claim(deps: TgDeps, tool: 'telegram_claim_code' | 'telegram_claim_phone', input: Record<string, string>) {
  try {
    return { ok: true as const, data: (await deps.platform.call(tool, `tg:${input.tgUserId}`, input)) as { firstName: string; courses: string[] } }
  } catch (e) {
    if (e instanceof PlatformError && e.status < 500) return { ok: false as const, code: e.code }
    throw e
  }
}

async function unlink(deps: TgDeps, chatId: string, tgUserId: string) {
  await deps.platform.call('telegram_unlink', `tg:${tgUserId}`, { tgUserId }).catch(() => {})
  await deps.db.query(`UPDATE tg_chats SET linked=false, updated_at=now() WHERE chat_id=$1`, [chatId])
}

/** يعالج تحديثًا واحدًا. يعيد وصفًا قصيرًا (للسجل والاختبارات) */
export async function handleUpdate(deps: TgDeps, u: any): Promise<string> {
  // تكرار التحديث نفسه (إعادة إرسال تليغرام) ⇒ يُتجاهل
  if (typeof u?.update_id === 'number') {
    const r = await deps.db.query(`INSERT INTO tg_seen_updates (update_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING update_id`, [u.update_id])
    if (!r.rows.length) return 'dup'
  }

  // حظر البوت ⇒ فكّ الربط
  const mc = u?.my_chat_member
  if (mc?.chat?.type === 'private' && mc?.new_chat_member?.status === 'kicked') {
    await unlink(deps, String(mc.chat.id), String(mc.from?.id ?? mc.chat.id))
    return 'blocked'
  }

  const m = u?.message
  if (!m || m.chat?.type !== 'private' || !m.from || m.from.is_bot) return 'ignored'
  const chatId = String(m.chat.id)
  const tgUserId = String(m.from.id)
  const text: string = typeof m.text === 'string' ? m.text.trim() : ''

  if (m.contact) {
    if (String(m.contact.user_id ?? '') !== tgUserId) {
      await say(deps, chatId, MSG.notOwnPhone, phoneKb)
      return 'contact:not-own'
    }
    const r = await claim(deps, 'telegram_claim_phone', { phone: String(m.contact.phone_number ?? ''), tgUserId, chatId })
    if (!r.ok) {
      await remember(deps.db, chatId, tgUserId, false)
      await say(deps, chatId, MSG.noMatch, removeKb)
      return `contact:${r.code}`
    }
    await remember(deps.db, chatId, tgUserId, true)
    await say(deps, chatId, MSG.linked(r.data.firstName, r.data.courses), removeKb)
    return 'linked:phone'
  }

  const start = /^\/start(?:@\w+)?(?:\s+([\w-]{10,64}))?$/.exec(text)
  if (start) {
    const code = start[1]
    if (!code) {
      await remember(deps.db, chatId, tgUserId, false)
      await say(deps, chatId, MSG.welcome, phoneKb)
      return 'welcome'
    }
    const r = await claim(deps, 'telegram_claim_code', { code, tgUserId, chatId })
    if (!r.ok) {
      await say(deps, chatId, MSG.codeExpired, phoneKb)
      return `code:${r.code}`
    }
    await remember(deps.db, chatId, tgUserId, true)
    await say(deps, chatId, MSG.linked(r.data.firstName, r.data.courses), removeKb)
    return 'linked:button'
  }

  if (/^\/stop(?:@\w+)?$/.test(text)) {
    await unlink(deps, chatId, tgUserId)
    await say(deps, chatId, MSG.stopped, removeKb)
    return 'stopped'
  }

  const known = (await deps.db.query<{ linked: boolean }>(`SELECT linked FROM tg_chats WHERE chat_id=$1`, [chatId])).rows[0]
  if (!known?.linked) {
    await remember(deps.db, chatId, tgUserId, false)
    await say(deps, chatId, MSG.welcome, phoneKb)
    return 'welcome'
  }
  await say(deps, chatId, MSG.info)
  return 'info'
}

// ───────────── الرسائل الجماعية ─────────────

export type Audience = 'all' | 'active'

/** يجلب المستلمين من المنصة ويضعهم في صندوق الإرسال */
export async function createBroadcast(deps: Pick<TgDeps, 'db' | 'platform'>, input: { text: string; audience: Audience; by: string }) {
  const text = input.text.trim()
  if (text.length < 2 || text.length > 4000) throw new Error('نص الرسالة بين 2 و4000 حرف')
  const { chatIds } = (await deps.platform.call('telegram_recipients', 'tg:broadcast', { audience: input.audience })) as { chatIds: string[] }
  const ids = [...new Set(chatIds.filter((c) => /^-?\d{1,20}$/.test(c)))]
  const b = (await deps.db.query<{ id: string }>(`INSERT INTO tg_broadcasts (text, audience, total, created_by) VALUES ($1,$2,$3,$4) RETURNING id`, [text, input.audience, ids.length, input.by])).rows[0]!
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500)
    await deps.db.query(`INSERT INTO tg_outbox (broadcast_id, chat_id) SELECT $1, unnest($2::text[])`, [b.id, part])
  }
  return { id: b.id, total: ids.length }
}

/**
 * يرسل دفعة (حد تليغرام نحو 30 رسالة/ثانية؛ نرسل 25 كل ثانية).
 * 429 ⇒ ينتظر retry_after. 403 (حظر البوت) ⇒ فشل نهائي وفكّ الربط. 3 محاولات للأخطاء الأخرى.
 */
export async function sendBroadcastBatch(deps: TgDeps, limit = 25): Promise<{ sent: number; failed: number }> {
  const rows = (
    await deps.db.query<{ id: string; chat_id: string; text: string; attempts: number; broadcast_id: string }>(
      `SELECT o.id, o.chat_id, b.text, o.attempts, o.broadcast_id FROM tg_outbox o JOIN tg_broadcasts b ON b.id=o.broadcast_id
       WHERE o.status='pending' AND o.next_at <= now() ORDER BY o.id LIMIT $1`,
      [limit]
    )
  ).rows
  let sent = 0
  let failed = 0
  for (const r of rows) {
    const res = await tgCall(deps, 'sendMessage', { chat_id: r.chat_id, text: r.text, disable_web_page_preview: true }).catch((e) => ({ ok: false, error_code: 0, description: (e as Error).message }) as Awaited<ReturnType<typeof tgCall>>)
    if (res.ok) {
      await deps.db.query(`UPDATE tg_outbox SET status='sent', sent_at=now(), attempts=attempts+1 WHERE id=$1`, [r.id])
      sent++
    } else if (res.error_code === 429) {
      const wait = Math.min(300, Math.max(1, res.parameters?.retry_after ?? 5))
      await deps.db.query(`UPDATE tg_outbox SET next_at=now() + ($2 || ' seconds')::interval WHERE id=$1`, [r.id, String(wait)])
      break
    } else if (res.error_code === 403 || r.attempts + 1 >= 3 || res.error_code === 400) {
      await deps.db.query(`UPDATE tg_outbox SET status='failed', error=$2, attempts=attempts+1 WHERE id=$1`, [r.id, String(res.description ?? res.error_code).slice(0, 200)])
      if (res.error_code === 403) {
        const tg = (await deps.db.query<{ tg_user_id: string }>(`SELECT tg_user_id FROM tg_chats WHERE chat_id=$1`, [r.chat_id])).rows[0]
        await unlink(deps, r.chat_id, tg?.tg_user_id ?? r.chat_id)
      }
      failed++
    } else {
      await deps.db.query(`UPDATE tg_outbox SET attempts=attempts+1, next_at=now() + interval '30 seconds', error=$2 WHERE id=$1`, [r.id, String(res.description ?? '').slice(0, 200)])
    }
  }
  return { sent, failed }
}

export async function broadcastsSummary(db: Db, limit = 10) {
  return (
    await db.query(
      `SELECT b.id, b.text, b.audience, b.total, b.created_at,
              count(*) FILTER (WHERE o.status='sent')::int sent,
              count(*) FILTER (WHERE o.status='failed')::int failed,
              count(*) FILTER (WHERE o.status='pending')::int pending
       FROM tg_broadcasts b LEFT JOIN tg_outbox o ON o.broadcast_id=b.id
       GROUP BY b.id ORDER BY b.created_at DESC LIMIT $1`,
      [limit]
    )
  ).rows
}

export const TG_COMMANDS = [
  { command: 'start', description: 'ربط حسابك في منصة مدرسة' },
  { command: 'stop', description: 'إيقاف التنبيهات' }
]
