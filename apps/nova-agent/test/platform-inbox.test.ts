import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createAdminApi } from '../src/admin/api.js'
import { DbLedger } from '../src/ai/ledger.js'
import { createDb, type Db } from '../src/db/index.js'
import { ESCALATION_HOLDING_LINE, looksLikeInternalNote, makeBackend, staffReply } from '../src/mcp/backend.js'
import { sendPending } from '../src/meta/sender.js'
import { PlatformError, type PlatformClient } from '../src/platform/client.js'
import { pullPlatformInbox, type InboxEvent } from '../src/platform/inbox.js'

let db: Db
let events: InboxEvent[] = []
let calls: { tool: string; input: any }[] = []
const platform: PlatformClient = {
  async call(tool, _ref, input: any) {
    calls.push({ tool, input })
    if (tool === 'list_owner_inbox') return { events: events.filter((e) => !input.since || e.at > input.since) }
    if (tool === 'reply_support_ticket') return { id: 'aaaaaaaa-0000-4000-8000-000000000099' }
    if (tool === 'resolve_voicemail') return { ok: true }
    if (tool === 'get_voicemail_audio') return { mime: 'audio/wav', base64: Buffer.from('RIFF').toString('base64') }
    throw new PlatformError('UNKNOWN_TOOL', 404)
  },
  grantStatus: async () => ({ verified: false, expiresAt: null })
}

const T1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const ticket = (id: string, at: string, extra: Partial<Extract<InboxEvent, { type: 'ticket_message' }>> = {}): InboxEvent => ({
  type: 'ticket_message',
  id,
  at,
  ticketId: T1,
  ticketNumber: 42,
  kindAr: 'التوصيل',
  subject: 'الكتب لم تصل',
  sensitive: false,
  from: 'student',
  authorName: 'أمين',
  isFirst: false,
  text: 'متى تصل الكتب؟',
  hasFile: false,
  ...extra
})
const call = (id: string, at: string, phone = '0550000009'): InboxEvent => ({ type: 'voicemail', id, at, phone, simSlot: 2, choice: '3', durationSec: 35, hasRecording: true, customerName: 'أمين', orderNumber: 'MD-1' })

beforeAll(async () => {
  db = await createDb('pglite://memory')
})
afterAll(async () => db.close())
beforeEach(async () => {
  events = []
  calls = []
  await db.exec(`TRUNCATE conversations, messages, outbox, settings CASCADE`)
})

const convs = async () => (await db.query<any>(`SELECT * FROM conversations WHERE channel='platform' ORDER BY created_at`)).rows
const msgs = async (cid: string) => (await db.query<any>(`SELECT * FROM messages WHERE conversation_id=$1 ORDER BY created_at`, [cid])).rows

describe('تبويب المنصة: الشكاوى والمكالمات', () => {
  it('تذكرة جديدة ⇒ محادثة تحتاج تدخّل المدير، بلا رد آلي، ولا تتكرر', async () => {
    events = [ticket('m1', '2026-12-16T19:00:00.000Z', { isFirst: true, text: 'طلبت الاشتراك ولم تصلني الكتب' })]
    expect((await pullPlatformInbox(db, platform)).added).toBe(1)
    expect((await pullPlatformInbox(db, platform)).added).toBe(0)
    const [c] = await convs()
    expect(c).toMatchObject({ page_id: 'ticket', external_user_id: T1, needs_human: true, auto_reply_paused: true, status: 'waiting_human' })
    const [m] = await msgs(c.id)
    expect(m.text).toBe('🎫 تذكرة #42 · التوصيل · الكتب لم تصل\n\nطلبت الاشتراك ولم تصلني الكتب')
    expect((await db.query<any>(`SELECT value FROM settings WHERE key='platform.inbox.cursor'`)).rows[0].value).toBe('2026-12-16T19:00:00.000Z')
    expect(calls.at(-1)).toEqual({ tool: 'list_owner_inbox', input: { since: '2026-12-16T19:00:00.000Z' } })
    expect((await db.query(`SELECT * FROM jobs`)).rows).toHaveLength(0)
  })

  it('الشكوى الحساسة لا تحمل نصًّا', async () => {
    events = [ticket('m2', '2026-12-16T19:01:00.000Z', { isFirst: true, sensitive: true, text: null })]
    await pullPlatformInbox(db, platform)
    const [c] = await convs()
    expect((await msgs(c.id))[0].text).toContain('🔒 شكوى حساسة')
  })

  it('رد المدير من التطبيق يُكتب في التذكرة، ولا يعود مكررًا عند السحب التالي', async () => {
    events = [ticket('m1', '2026-12-16T19:00:00.000Z', { isFirst: true })]
    await pullPlatformInbox(db, platform)
    const [c] = await convs()
    await staffReply(db, c.id, 'ستصلك غدًا إن شاء الله', 'owner')
    const r = await sendPending({ db, key: null, platform })
    expect(r.sent).toBe(1)
    expect(calls.find((x) => x.tool === 'reply_support_ticket')?.input).toEqual({ ticketId: T1, text: 'ستصلك غدًا إن شاء الله' })
    // المنصة تعيد ردّ المدير ضمن الأحداث: لا يُدرج مرة ثانية
    events.push(ticket('aaaaaaaa-0000-4000-8000-000000000099', '2026-12-16T19:05:00.000Z', { from: 'staff', text: 'ستصلك غدًا إن شاء الله' }))
    await pullPlatformInbox(db, platform)
    expect((await msgs(c.id)).map((m: any) => m.author)).toEqual(['user', 'staff'])
    expect((await convs())[0].needs_human).toBe(false)
  })

  it('رد من المنصة مباشرة يظهر في الخيط ويرفع «تحتاج تدخلًا»', async () => {
    events = [ticket('m1', '2026-12-16T19:00:00.000Z', { isFirst: true }), ticket('m3', '2026-12-16T19:02:00.000Z', { from: 'staff', authorName: 'موظف', text: 'تم الشحن' })]
    await pullPlatformInbox(db, platform)
    const [c] = await convs()
    expect(c.needs_human).toBe(false)
    expect((await msgs(c.id)).map((m: any) => [m.author, m.text])).toEqual([
      ['user', '🎫 تذكرة #42 · التوصيل · الكتب لم تصل\n\nمتى تصل الكتب؟'],
      ['staff', 'تم الشحن']
    ])
  })

  it('تذاكر المنصة تدخل دفعة إشراف Claude ويرد عليها، والرسائل الصوتية تبقى للمدير وحده', async () => {
    events = [ticket('m1', '2026-12-16T19:00:00.000Z', { isFirst: true }), call('c1', '2026-12-16T19:10:00.000Z')]
    await pullPlatformInbox(db, platform)
    const all = await convs()
    const t = all.find((c: any) => c.page_id === 'ticket')
    const v = all.find((c: any) => c.page_id === 'voicemail')
    const backend = makeBackend(db, platform)
    const ctx = { studentId: null, ctx: { caller: 'claude_mcp', conversationId: null, grant: null, now: new Date() } } as any
    const batch = (await backend.call('get_review_batch', {}, ctx)) as { conversations: { id: string }[] }
    expect(batch.conversations.map((c) => c.id)).toEqual([t.id])
    await expect(staffReply(db, v.id, 'رد آلي', 'claude')).rejects.toThrow('OWNER_ONLY')
    await staffReply(db, t.id, 'تصل الكتب الأحد', 'claude')
    const r = await sendPending({ db, key: null, platform })
    expect(r).toBeTruthy()
    expect(calls.some((c) => c.tool === 'reply_support_ticket' && c.input.text === 'تصل الكتب الأحد')).toBe(true)
    const after = (await backend.call('get_review_batch', {}, ctx)) as { conversations: unknown[] }
    expect(after.conversations).toHaveLength(0)
  })

  it('send_replies_batch: نص مع تحويل = ملاحظة داخلية للمدير لا تُرسل، والزبون يتلقى السطر المحايد فقط، والمحوَّلة لا تعود في الدفعة التالية', async () => {
    events = [ticket('m1', '2026-12-16T19:00:00.000Z', { isFirst: true })]
    await pullPlatformInbox(db, platform)
    const [t] = await convs()
    const backend = makeBackend(db, platform)
    const ctx = { studentId: null, ctx: { caller: 'claude_mcp', conversationId: null, grant: null, now: new Date() } } as any
    const note = 'تلميذ يسأل عن موعد دروس الزوم. لا معلومة في الأدوات؛ يحتاج رد المدير.'
    const res = (await backend.call('send_replies_batch', { replies: [{ conversationId: t.id, text: note, escalate: true }] }, ctx)) as any
    expect(res).toEqual({ sent: 1, escalated: 1, failed: [] })
    const [c] = await convs()
    expect(c.needs_human).toBe(true)
    expect(c.needs_human_reason).toContain('يحتاج رد المدير')
    expect(c.needs_human_reason.startsWith('حوّلها Claude للمدير')).toBe(true)
    const out = (await msgs(t.id)).filter((m: any) => m.direction === 'out')
    expect(out.map((m: any) => m.text)).toEqual([ESCALATION_HOLDING_LINE])
    const ob = (await db.query<any>(`SELECT payload FROM outbox WHERE conversation_id=$1`, [t.id])).rows
    expect(ob.map((o: any) => (typeof o.payload === 'string' ? JSON.parse(o.payload) : o.payload).text)).toEqual([ESCALATION_HOLDING_LINE])
    const again = (await backend.call('get_review_batch', {}, ctx)) as { conversations: unknown[] }
    expect(again.conversations).toHaveLength(0)
    // تحويل ثانٍ في المهلة نفسها: لا سطر محايد مكرر
    const res2 = (await backend.call('send_replies_batch', { replies: [{ conversationId: t.id, text: 'ملاحظة أخرى', escalate: true }] }, ctx)) as any
    expect(res2).toEqual({ sent: 0, escalated: 1, failed: [] })
    expect((await msgs(t.id)).filter((m: any) => m.direction === 'out')).toHaveLength(1)
    events = [ticket('m2', '2026-12-16T20:00:00.000Z', { text: 'وصلني رقم الطلب' })]
    await pullPlatformInbox(db, platform)
    const back = (await backend.call('get_review_batch', {}, ctx)) as { conversations: unknown[] }
    expect(back.conversations).toHaveLength(1)
  })

  it('نص يشبه ملاحظة داخلية لا يُرسل أبدًا من Claude: send_social_reply يُرفض، والدفعة تحوّله بدل إرساله', async () => {
    events = [ticket('m1', '2026-12-16T19:00:00.000Z', { isFirst: true })]
    await pullPlatformInbox(db, platform)
    const [t] = await convs()
    const backend = makeBackend(db, platform)
    const ctx = { studentId: null, ctx: { caller: 'claude_mcp', conversationId: null, grant: null, now: new Date() } } as any
    const leak = 'شخص يقدّم نفسه كأستاذ يطلب رقم هاتف الدكتور. لا نعطي بيانات شخصية؛ القرار للمدير.'
    await expect(staffReply(db, t.id, leak, 'claude')).rejects.toThrow('INTERNAL_NOTE_NOT_SENT')
    const res = (await backend.call('send_replies_batch', { replies: [{ conversationId: t.id, text: leak }] }, ctx)) as any
    expect(res).toEqual({ sent: 1, escalated: 1, failed: [] })
    const out = (await msgs(t.id)).filter((m: any) => m.direction === 'out').map((m: any) => m.text)
    expect(out).toEqual([ESCALATION_HOLDING_LINE])
    // المدير نفسه من التطبيق يكتب ما يشاء
    await staffReply(db, t.id, 'القرار للمدير', 'owner')
  })

  it('looksLikeInternalNote: يلتقط ملاحظات 17 ديسمبر ولا يلتقط ردودًا عادية للزبون', () => {
    const leaks = [
      'شخص يقدّم نفسه كأستاذ العلوم الفيزيائية يطلب رقم هاتف الدكتور حيقون للتواصل المباشر. لا نعطي بيانات شخصية؛ القرار للمدير.',
      'تلميذ (آداب وفلسفة) يسأل هل الأستاذ حيقون موجود في «منصة ألفا التعليمية». لا معلومة في الأدوات عن منصة ألفا؛ يحتاج رد المدير.',
      'التلميذ (آداب وفلسفة) أكّد سؤاله: هل الأستاذ يدرّس أيضًا في «منصة ألفا التعليمية»؟ لا توجد معلومة في الأدوات — يحتاج رد المدير.',
      'سؤال عن استمرار الأستاذ في منصة Alpha (منصة أخرى) — يحتاج جواب المدير، لا معلومة عنه في الأدوات.',
      'التلميذ (إنستغرام، غير متحقَّق منه) أرسل مرفقًا فقط دون نص. لا يمكن الاطلاع على المرفق من الأدوات؛ يحتاج مراجعة بشرية للمرفق.',
      'تلميذ مهتم بعرض الفصلين بلا بطاقة ذهبية، يسأل عن الدفع عبر CCP. الدفع بـ CCP غير موجود في الأدوات؛ يحتاج قرار المدير.'
    ]
    for (const l of leaks) expect(looksLikeInternalNote(l), l).toBe(true)
    const ok = [
      'مرحبا بك 🌷 سجّل في madrasadz.com ثم ادخل إلى «الكتب والدورات» واختر دورتك.',
      'الاشتراك السنوي 6900 دج مع الكتب والتوصيل.',
      'وعليكم السلام ورحمة الله 🌷 أهلًا بك في منصة مدرسة. كيف نقدر نساعدك؟',
      ESCALATION_HOLDING_LINE
    ]
    for (const o of ok) expect(looksLikeInternalNote(o), o).toBe(false)
  })

  it('رسالة صوتية ⇒ محادثة بالرقم، والمكالمات من الرقم نفسه في محادثة واحدة، و«الرد» يغلقها في المنصة', async () => {
    events = [call('c1', '2026-12-16T19:10:00.000Z'), call('c2', '2026-12-16T19:20:00.000Z')]
    await pullPlatformInbox(db, platform)
    const all = await convs()
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ page_id: 'voicemail', external_user_id: '0550000009', needs_human: true })
    const ms = await msgs(all[0].id)
    expect(ms[0].text).toBe('🎙 رسالة صوتية (0:35)\nالرقم: 0550000009 · الشريحة 2\nأمين · الطلب MD-1\nاختار في القائمة: 3')
    expect(ms[0].attachments).toEqual([{ type: 'audio', source: 'platform_voicemail', id: 'c1' }])
    await staffReply(db, all[0].id, 'اتصلت به وشرحت له', 'owner')
    expect((await sendPending({ db, key: null, platform })).sent).toBe(1)
    expect(calls.filter((x) => x.tool === 'resolve_voicemail').map((x) => x.input)).toEqual([
      { id: 'c1', note: 'اتصلت به وشرحت له' },
      { id: 'c2', note: 'اتصلت به وشرحت له' }
    ])
  })
})

describe('تطبيق المدير: تشغيل التسجيل', () => {
  it('الرسالة تُعلَّم hasAudio، والتسجيل يُجلب من المنصة ثنائيًّا', async () => {
    events = [call('c1', '2026-12-16T19:10:00.000Z')]
    await pullPlatformInbox(db, platform)
    const [c] = await convs()
    const PW = 'owner-pass-123456'
    const admin = createAdminApi({ db, platform, ownerPassword: PW, engine: { ledger: new DbLedger(db), keyFor: () => undefined, breakers: new Map() } })
    const { createServer } = await import('node:http')
    const server = createServer(async (req, res) => {
      let raw = ''
      for await (const ch of req) raw += ch
      if (!(await admin(req, res, new URL(req.url ?? '/', 'http://x'), raw))) res.writeHead(404).end()
    })
    await new Promise<void>((r) => server.listen(0, r))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/admin/api/`
    try {
      const login = (await (await fetch(base + 'login', { method: 'POST', body: JSON.stringify({ password: PW }) })).json()) as { token: string }
      const auth = { authorization: `Bearer ${login.token}` }
      const d = (await (await fetch(base + `conversations/${c.id}`, { headers: auth })).json()) as any
      expect(d.messages[0].hasAudio).toBe(true)
      const a = await fetch(base + `conversations/${c.id}/messages/${d.messages[0].id}/audio`, { headers: auth })
      expect(a.status).toBe(200)
      expect(a.headers.get('content-type')).toBe('audio/wav')
      expect(Buffer.from(await a.arrayBuffer()).toString()).toBe('RIFF')
      expect((await fetch(base + `conversations/${c.id}/messages/${d.messages[0].id}/audio`)).status).toBe(401)
    } finally {
      server.close()
    }
  })
})
