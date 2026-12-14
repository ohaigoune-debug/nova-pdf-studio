import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createDb, type Db } from '../src/db/index.js'
import { ingestEvents } from '../src/ingest.js'
import { staffReply } from '../src/mcp/backend.js'
import { sendPending, splitText } from '../src/meta/sender.js'
import { decrypt, encrypt, savePageToken, tokenFor } from '../src/meta/tokens.js'
import { isPureGreeting, judgeLocalReply, priceLikeNumbers } from '../src/ai/grounding.js'

let db: Db
const key = randomBytes(32)
let calls: { url: string; auth: string; body: any }[] = []
let reply: () => Response = () => new Response(JSON.stringify({ recipient_id: 'U1', message_id: 'mid.1' }))
const fakeFetch = (async (url: string, init: RequestInit) => {
  calls.push({ url, auth: String((init.headers as Record<string, string>).authorization), body: JSON.parse(String(init.body)) })
  return reply()
}) as unknown as typeof fetch
const deps = (now = new Date()) => ({ db, key, fetchImpl: fakeFetch, now: () => now })

beforeAll(async () => {
  db = await createDb('pglite://memory')
})
afterAll(async () => db.close())
beforeEach(async () => {
  calls = []
  reply = () => new Response(JSON.stringify({ recipient_id: 'U1', message_id: 'mid.1' }))
  await db.exec(`TRUNCATE conversations, messages, outbox, comments, page_tokens CASCADE`)
})

async function conv(channel: 'facebook' | 'instagram', owner: string, user = 'U1') {
  await ingestEvents(db, [{ kind: 'message', channel, idempotencyKey: `${channel}:msg:${owner}${user}`, pageOrIgId: owner, senderId: user, text: 'سلام', attachments: [], at: new Date() }])
  return (await db.query<{ id: string }>(`SELECT id FROM conversations WHERE page_id=$1`, [owner])).rows[0]!.id
}

describe('رموز الصفحات', () => {
  it('تُحفظ مشفّرة ولا يظهر الرمز في القاعدة', async () => {
    await savePageToken(db, key, { pageId: 'P1', pageName: 'صفحة', igUserId: 'IG1', token: 'EAAG-secret-token-value-123456789' })
    const raw = (await db.query<any>(`SELECT token_enc FROM page_tokens`)).rows[0].token_enc
    expect(raw).not.toContain('secret')
    expect(await tokenFor(db, key, 'facebook', 'P1')).toBe('EAAG-secret-token-value-123456789')
    expect(await tokenFor(db, key, 'instagram', 'IG1')).toBe('EAAG-secret-token-value-123456789')
    expect(() => decrypt(encrypt('x', key), randomBytes(32))).toThrow()
  })
})

describe('المرسل', () => {
  it('يرسل رد الموظف إلى Messenger بالرمز في الترويسة لا في الرابط', async () => {
    await savePageToken(db, key, { pageId: 'P1', pageName: 'صفحة', igUserId: null, token: 'TOKEN-P1-xxxxxxxxxxxxxxxxxxxxxxxx' })
    const c = await conv('facebook', 'P1')
    await staffReply(db, c, 'الاشتراك السنوي 6900 دج', 'claude')
    expect(await sendPending(deps())).toEqual({ sent: 1, failed: 0, retried: 0 })
    expect(calls[0]!.url).toMatch(/\/me\/messages$/)
    expect(calls[0]!.url).not.toContain('TOKEN')
    expect(calls[0]!.auth).toBe('Bearer TOKEN-P1-xxxxxxxxxxxxxxxxxxxxxxxx')
    expect(calls[0]!.body).toEqual({ recipient: { id: 'U1' }, messaging_type: 'RESPONSE', message: { text: 'الاشتراك السنوي 6900 دج' } })
    expect((await db.query<any>(`SELECT status, external_id FROM outbox`)).rows[0]).toEqual({ status: 'sent', external_id: 'mid.1' })
    expect(await sendPending(deps())).toEqual({ sent: 0, failed: 0, retried: 0 })
  })
  it('إنستغرام: يستعمل رمز الصفحة المربوطة بالحساب', async () => {
    await savePageToken(db, key, { pageId: 'P2', pageName: 'صفحة', igUserId: 'IG9', token: 'TOKEN-P2-xxxxxxxxxxxxxxxxxxxxxxxx' })
    const c = await conv('instagram', 'IG9')
    await staffReply(db, c, 'مرحبا', 'claude')
    expect((await sendPending(deps())).sent).toBe(1)
    expect(calls[0]!.auth).toContain('TOKEN-P2')
  })
  it('دون رمز للصفحة ⇒ يبقى معلّقًا دون استهلاك المحاولات، ويُرسل بعد إضافة الرمز', async () => {
    const c = await conv('facebook', 'P3')
    await staffReply(db, c, 'رد', 'claude')
    const t0 = new Date()
    expect((await sendPending(deps(t0))).retried).toBe(1)
    expect((await db.query<any>(`SELECT status, attempts, last_error FROM outbox`)).rows[0]).toMatchObject({ status: 'pending', attempts: 0 })
    await savePageToken(db, key, { pageId: 'P3', pageName: null, igUserId: null, token: 'TOKEN-P3-xxxxxxxxxxxxxxxxxxxxxxxx' })
    expect((await sendPending(deps(new Date(t0.getTime() + 60_000)))).sent).toBe(1)
  })
  it('خطأ دائم (خارج نافذة 24 ساعة) ⇒ failed مباشرة دون تكرار', async () => {
    await savePageToken(db, key, { pageId: 'P4', pageName: null, igUserId: null, token: 'TOKEN-P4-xxxxxxxxxxxxxxxxxxxxxxxx' })
    reply = () => new Response(JSON.stringify({ error: { message: 'outside window', code: 10, error_subcode: 2018278 } }), { status: 400 })
    const c = await conv('facebook', 'P4')
    await staffReply(db, c, 'رد', 'claude')
    expect((await sendPending(deps())).failed).toBe(1)
    expect((await db.query<any>(`SELECT status FROM outbox`)).rows[0].status).toBe('failed')
  })
  it('خطأ مؤقت ⇒ إعادة محاولة بتأخير، ورد أقدم من 23 ساعة لا يُرسل', async () => {
    await savePageToken(db, key, { pageId: 'P5', pageName: null, igUserId: null, token: 'TOKEN-P5-xxxxxxxxxxxxxxxxxxxxxxxx' })
    reply = () => new Response('{}', { status: 500 })
    const c = await conv('facebook', 'P5')
    await staffReply(db, c, 'رد', 'claude')
    const t0 = new Date()
    expect((await sendPending(deps(t0))).retried).toBe(1)
    expect((await sendPending(deps(new Date(t0.getTime() + 1000)))).retried).toBe(0) // التأخير
    expect((await sendPending(deps(new Date(t0.getTime() + 24 * 3600_000)))).sent).toBe(0)
    expect((await db.query<any>(`SELECT status, last_error FROM outbox`)).rows[0]).toEqual({ status: 'failed', last_error: 'EXPIRED_24H' })
  })
  it('رد على تعليق: فيسبوك /comments وإنستغرام /replies', async () => {
    await savePageToken(db, key, { pageId: 'P6', pageName: null, igUserId: 'IG6', token: 'TOKEN-P6-xxxxxxxxxxxxxxxxxxxxxxxx' })
    await db.query(`INSERT INTO comments (channel, page_id, external_comment_id, text) VALUES ('facebook','P6','C1','كم السعر'),('instagram','IG6','C2','كم')`)
    await db.query(`INSERT INTO outbox (idempotency_key, kind, payload) VALUES ('k1','comment_reply','{"commentId":"C1","text":"راسلنا"}'),('k2','comment_reply','{"commentId":"C2","text":"راسلنا"}')`)
    reply = () => new Response(JSON.stringify({ id: 'R1' }))
    expect((await sendPending(deps())).sent).toBe(2)
    expect(calls.map((c) => c.url.split('/').slice(-2).join('/'))).toEqual(['C1/comments', 'C2/replies'])
    expect((await db.query<any>(`SELECT replied FROM comments`)).rows.every((r) => r.replied)).toBe(true)
  })
  it('يقسم الرسائل الطويلة', () => {
    const parts = splitText('أ'.repeat(1500) + '\n' + 'ب'.repeat(900), 2000)
    expect(parts).toHaveLength(2)
    expect(parts.every((p) => p.length <= 2000)).toBe(true)
  })
})

describe('حارس الهلوسة (وضع المسودة)', () => {
  const tool = [{ role: 'tool' as const, callId: '1', name: 'get_course_price', result: '{"offers":[{"amountDzd":6900},{"amountDzd":5900}],"label":"بكالوريا 2027"}' }]
  it('التحية المجردة فقط', () => {
    expect(isPureGreeting('السلام عليكم')).toBe(true)
    expect(isPureGreeting('Bonjour !')).toBe(true)
    expect(isPureGreeting('السلام عليكم بكم الاشتراك السنوي')).toBe(false)
    expect(isPureGreeting('سلام عليكم استاد')).toBe(true)
    expect(isPureGreeting('السلام عليكم ورحمة الله يا أستاذ')).toBe(true)
    expect(isPureGreeting('استاذ')).toBe(false)
  })
  it('الأرقام: صيغ عربية وفواصل', () => {
    expect(priceLikeNumbers('السعر ٦٩٠٠ دج أو 5 900 دج')).toEqual([6900, 5900])
  })
  it('يرسل الأسعار المطابقة فقط', () => {
    expect(judgeLocalReply({ mode: 'draft', intent: 'sales', text: 'الرقمي 5900 دج ومع الكتاب 6900 دج لبكالوريا 2027', turns: tool }).send).toBe(true)
    expect(judgeLocalReply({ mode: 'draft', intent: 'sales', text: 'العرض اليوم 4900 دج', turns: tool }).send).toBe(false)
    expect(judgeLocalReply({ mode: 'draft', intent: 'sales', text: 'السعر 6900 دج', turns: [] }).send).toBe(false)
    expect(judgeLocalReply({ mode: 'draft', intent: 'pedagogy', text: 'شرح', turns: tool }).send).toBe(false)
    expect(judgeLocalReply({ mode: 'draft', intent: 'sales', text: 'عذرًا، لا توجد دورات متاحة للشعب العلمية', turns: tool }).send).toBe(false)
    expect(judgeLocalReply({ mode: 'draft', intent: 'sales', text: 'يمكنك التسجيل من الموقع', turns: tool }).send).toBe(false)
    expect(judgeLocalReply({ mode: 'auto', intent: 'general', text: 'أي شيء', turns: [] }).send).toBe(true)
  })
})
