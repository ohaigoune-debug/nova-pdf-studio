import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createDb, type Db } from '../src/db/index.js'
import { PlatformError, type PlatformClient } from '../src/platform/client.js'
import { checkSecret, createBroadcast, handleUpdate, MSG, sendBroadcastBatch, SHARE_PHONE } from '../src/telegram/bot.js'

let db: Db
let sent: { method: string; body: any }[] = []
let tgReply: (body: any) => any = () => ({ ok: true, result: {} })
const fakeFetch = (async (url: string, init: RequestInit) => {
  const body = JSON.parse(String(init.body))
  sent.push({ method: url.split('/').pop()!, body })
  return new Response(JSON.stringify(tgReply(body)))
}) as any

let platformCalls: { tool: string; input: any }[] = []
const platform: PlatformClient = {
  async call(tool, _ref, input: any) {
    platformCalls.push({ tool, input })
    if (tool === 'telegram_claim_code') {
      if (input.code === 'GOODCODE1234567890ab') return { firstName: 'أمين', courses: ['دورة اللغة العربية 2027'] }
      throw new PlatformError('NOT_FOUND', 404)
    }
    if (tool === 'telegram_claim_phone') {
      if (input.phone.endsWith('661234567')) return { firstName: 'سارة', courses: [] }
      throw new PlatformError('NOT_FOUND', 404)
    }
    if (tool === 'telegram_unlink') return { unlinked: true }
    if (tool === 'telegram_recipients') return { chatIds: ['11', '12', '13', '12', 'bad'] }
    throw new PlatformError('UNKNOWN_TOOL', 404)
  },
  grantStatus: async () => ({ verified: false, expiresAt: null })
}
const deps = () => ({ db, platform, token: '1:test', fetchImpl: fakeFetch })
let uid = 1000
const msg = (text: string | null, from = 77, extra: any = {}) => ({ update_id: ++uid, message: { message_id: uid, chat: { id: from, type: 'private' }, from: { id: from, is_bot: false, first_name: 'X' }, ...(text === null ? {} : { text }), ...extra } })
const lastText = () => sent.filter((s) => s.method === 'sendMessage').at(-1)?.body

beforeAll(async () => {
  db = await createDb('pglite://memory')
})
afterAll(async () => db.close())
beforeEach(async () => {
  sent = []
  platformCalls = []
  tgReply = () => ({ ok: true, result: {} })
  await db.exec(`TRUNCATE tg_chats, tg_seen_updates, tg_broadcasts, tg_outbox CASCADE`)
})

describe('سر الويب هوك', () => {
  it('يقبل السر المطابق فقط', () => {
    expect(checkSecret('a'.repeat(32), 'a'.repeat(32))).toBe(true)
    expect(checkSecret('b'.repeat(32), 'a'.repeat(32))).toBe(false)
    expect(checkSecret(undefined, 'a'.repeat(32))).toBe(false)
    expect(checkSecret('short', 'short')).toBe(false)
  })
})

describe('الربط', () => {
  it('زر المنصة: /start <رمز> ⇒ ربط ورسالة باسمه ودورته', async () => {
    expect(await handleUpdate(deps(), msg('/start GOODCODE1234567890ab'))).toBe('linked:button')
    expect(platformCalls[0]).toEqual({ tool: 'telegram_claim_code', input: { code: 'GOODCODE1234567890ab', tgUserId: '77', chatId: '77' } })
    expect(lastText().text).toBe(MSG.linked('أمين', ['دورة اللغة العربية 2027']))
    expect(lastText().text).not.toMatch(/توقف|تعطل/)
  })
  it('رمز منتهٍ ⇒ يطلب الضغط على الزر من جديد مع زر مشاركة الرقم', async () => {
    expect(await handleUpdate(deps(), msg('/start EXPIREDCODE123456789'))).toBe('code:NOT_FOUND')
    expect(lastText().text).toBe(MSG.codeExpired)
    expect(lastText().reply_markup.keyboard[0][0]).toEqual({ text: SHARE_PHONE, request_contact: true })
  })
  it('/start وحده ⇒ ترحيب وزر مشاركة الرقم', async () => {
    expect(await handleUpdate(deps(), msg('/start'))).toBe('welcome')
    expect(lastText().text).toBe(MSG.welcome)
  })
  it('مشاركة رقمه هو ⇒ ربط بالهاتف', async () => {
    expect(await handleUpdate(deps(), msg(null, 77, { contact: { phone_number: '+213661234567', user_id: 77 } }))).toBe('linked:phone')
    expect(lastText().reply_markup).toEqual({ remove_keyboard: true })
  })
  it('رقم شخص آخر ⇒ يُرفض دون نداء المنصة', async () => {
    expect(await handleUpdate(deps(), msg(null, 77, { contact: { phone_number: '+213661234567', user_id: 99 } }))).toBe('contact:not-own')
    expect(platformCalls).toEqual([])
  })
  it('رقم غير موجود ⇒ يوجّهه إلى زر المنصة', async () => {
    expect(await handleUpdate(deps(), msg(null, 77, { contact: { phone_number: '0699999999', user_id: 77 } }))).toBe('contact:NOT_FOUND')
    expect(lastText().text).toBe(MSG.noMatch)
  })
  it('رسالة عادية: غير المرتبط ⇒ ترحيب، والمرتبط ⇒ تعريف بالبوت', async () => {
    expect(await handleUpdate(deps(), msg('سلام'))).toBe('welcome')
    await handleUpdate(deps(), msg('/start GOODCODE1234567890ab'))
    expect(await handleUpdate(deps(), msg('سلام'))).toBe('info')
  })
  it('/stop والحظر ⇒ فكّ الربط في المنصة', async () => {
    await handleUpdate(deps(), msg('/start GOODCODE1234567890ab'))
    expect(await handleUpdate(deps(), msg('/stop'))).toBe('stopped')
    expect(await handleUpdate(deps(), { update_id: ++uid, my_chat_member: { chat: { id: 77, type: 'private' }, from: { id: 77 }, new_chat_member: { status: 'kicked' } } })).toBe('blocked')
    expect(platformCalls.filter((c) => c.tool === 'telegram_unlink')).toHaveLength(2)
  })
  it('التحديث المكرر يُتجاهل، والمجموعات تُتجاهل', async () => {
    const u = msg('/start')
    await handleUpdate(deps(), u)
    expect(await handleUpdate(deps(), u)).toBe('dup')
    expect(await handleUpdate(deps(), { update_id: ++uid, message: { chat: { id: -5, type: 'group' }, from: { id: 1 }, text: 'x' } })).toBe('ignored')
  })
})

describe('الرسائل الجماعية', () => {
  it('مستلمون فريدون صالحون، ودفعات محدودة', async () => {
    const b = await createBroadcast({ db, platform }, { text: 'الحصة اليوم 20:00 🔔', audience: 'all', by: 'owner' })
    expect(b.total).toBe(3)
    expect(await sendBroadcastBatch(deps(), 2)).toEqual({ sent: 2, failed: 0 })
    expect(await sendBroadcastBatch(deps(), 2)).toEqual({ sent: 1, failed: 0 })
    expect(await sendBroadcastBatch(deps(), 2)).toEqual({ sent: 0, failed: 0 })
  })
  it('429 ⇒ ينتظر، و403 ⇒ فشل نهائي وفكّ الربط', async () => {
    await createBroadcast({ db, platform }, { text: 'تنبيه', audience: 'active', by: 'owner' })
    tgReply = () => ({ ok: false, error_code: 429, parameters: { retry_after: 30 } })
    expect(await sendBroadcastBatch(deps())).toEqual({ sent: 0, failed: 0 })
    expect(await sendBroadcastBatch(deps())).toEqual({ sent: 0, failed: 0 }) // ما زال ينتظر
    await db.exec(`UPDATE tg_outbox SET next_at=now()`)
    tgReply = (body) => (body.chat_id === '11' ? { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' } : { ok: true })
    expect(await sendBroadcastBatch(deps())).toEqual({ sent: 2, failed: 1 })
    expect(platformCalls.filter((c) => c.tool === 'telegram_unlink')).toHaveLength(1)
  })
  it('نص فارغ أو طويل جدًّا ⇒ رفض', async () => {
    await expect(createBroadcast({ db, platform }, { text: ' ', audience: 'all', by: 'owner' })).rejects.toThrow()
    await expect(createBroadcast({ db, platform }, { text: 'x'.repeat(4001), audience: 'all', by: 'owner' })).rejects.toThrow()
  })
})
