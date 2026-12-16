import { createHash, createHmac, randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, type Db } from '../src/db/index.js'
import { createHttpServer } from '../src/http.js'
import { dbCallLogger, makeBackend } from '../src/mcp/backend.js'
import { createMcp, MCP_TOOLS } from '../src/mcp/server.js'
import { TEACHER_TOOLS } from '../src/teacher/mcp.js'
import type { PlatformClient } from '../src/platform/client.js'

const APP_SECRET = 'meta_secret_test'
const PASSWORD = 'owner-pass-123456'
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback'
let db: Db
let server: Server
let base: string
let token: string
let refresh: string
const platformCalls: string[] = []

/** منصة وهمية تتصرف كالبوابة: محادثة واحدة متحقَّق منها */
const platform: PlatformClient = {
  async call(tool, ref) {
    platformCalls.push(`${tool}:${ref}`)
    if (tool === 'get_student_subscription') return { status: 'ACTIVE', plan: 'ANNUAL', startsAt: null, endsAt: '2027-06-30T23:00:00.000Z' }
    if (tool === 'get_student_profile') return { firstName: 'أمين', level: '3 ثانوي', stream: 'آداب وفلسفة', accountStatus: 'ACTIVE', phone: '06•••••567' }
    if (tool === 'get_course_price') return { offers: [{ productId: 'p', label: 'سنوي', amountDzd: 6900, includesBook: true, source: 'live' }] }
    throw new Error('unexpected ' + tool)
  },
  async grantStatus() {
    return { verified: true, expiresAt: null }
  }
}

const post = (path: string, body: string, headers: Record<string, string> = {}) => fetch(base + path, { method: 'POST', body, headers, redirect: 'manual' })
const rpc = async (method: string, params: unknown = {}, auth = token) => {
  const r = await post('/mcp', JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), { authorization: `Bearer ${auth}`, 'content-type': 'application/json' })
  return { status: r.status, body: (await r.json()) as any }
}
const call = async (name: string, args: unknown = {}) => {
  const r = await rpc('tools/call', { name, arguments: args })
  return { isError: r.body.result.isError as boolean, data: JSON.parse(r.body.result.content[0].text) }
}
const signed = (body: string) => ({ 'x-hub-signature-256': 'sha256=' + createHmac('sha256', APP_SECRET).update(body).digest('hex'), 'content-type': 'application/json' })
const fbMessage = (mid: string, text: string, sender = 'U1') => JSON.stringify({ object: 'page', entry: [{ id: 'PAGE', messaging: [{ sender: { id: sender }, recipient: { id: 'PAGE' }, timestamp: Date.now(), message: { mid, text } }] }] })

const TG_SECRET = 'tg-secret-0123456789abcdef'
const tgUpdates: unknown[] = []

beforeAll(async () => {
  db = await createDb('pglite://memory')
  const backend = makeBackend(db, platform)
  const mcp = createMcp(db, backend, dbCallLogger(db), { publicUrl: 'https://agent.madrasadz.com', ownerPassword: PASSWORD })
  server = createHttpServer({ db, mcp, meta: { appId: '123', appSecret: APP_SECRET, verifyToken: 'vt' }, telegram: { secret: TG_SECRET, onUpdate: async (u) => void tgUpdates.push(u) } })
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}, 60_000)

afterAll(async () => {
  server.close()
  await db.close()
})

describe('الصحة والـWebhook', () => {
  it('/health', async () => {
    const r = await fetch(base + '/health')
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ ok: true, db: true })
  })
  it('مصافحة Meta', async () => {
    expect(await (await fetch(base + '/webhooks/meta?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=42')).text()).toBe('42')
    expect((await fetch(base + '/webhooks/meta?hub.mode=subscribe&hub.verify_token=no&hub.challenge=42')).status).toBe(403)
  })
  it('رسالة موقّعة تُحفظ مرة واحدة حتى لو أعادتها Meta، والمزوّرة تُرفض', async () => {
    const b = fbMessage('m.1', 'شحال سعر الدورة السنوية؟')
    expect(await (await post('/webhooks/meta', b, signed(b))).json()).toMatchObject({ stored: 1, duplicates: 0 })
    expect(await (await post('/webhooks/meta', b, signed(b))).json()).toMatchObject({ stored: 0, duplicates: 1 })
    expect((await post('/webhooks/meta', b, { 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) })).status).toBe(401)
    const msgs = await db.query(`SELECT * FROM messages`)
    expect(msgs.rows).toHaveLength(1)
    const jobs = await db.query(`SELECT * FROM jobs WHERE type='reply'`)
    expect(jobs.rows).toHaveLength(1)
  })
  it('ردّ موظف من Meta (echo) يُسكت الروبوت', async () => {
    const b = JSON.stringify({ object: 'page', entry: [{ id: 'PAGE', messaging: [{ sender: { id: 'PAGE' }, recipient: { id: 'U9' }, timestamp: Date.now(), message: { mid: 'm.e', text: 'رد يدوي', is_echo: true, app_id: 777 } }] }] })
    await post('/webhooks/meta', b, signed(b))
    const r = await db.query<{ human_took_over_at: Date | null }>(`SELECT human_took_over_at FROM conversations WHERE external_user_id='U9'`)
    expect(r.rows[0]!.human_took_over_at).not.toBeNull()
  })
})

describe('OAuth كما يفعل Claude', () => {
  const verifier = randomBytes(40).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  let clientId: string
  it('المسارات المعرّفة', async () => {
    expect(await (await fetch(base + '/.well-known/oauth-protected-resource')).json()).toMatchObject({ resource: 'https://agent.madrasadz.com/mcp' })
    expect(await (await fetch(base + '/.well-known/oauth-authorization-server')).json()).toMatchObject({ code_challenge_methods_supported: ['S256'] })
  })
  it('تسجيل العميل: روابط Claude فقط', async () => {
    expect((await post('/oauth/register', JSON.stringify({ redirect_uris: ['https://evil.example/cb'] }))).status).toBe(400)
    const r = await post('/oauth/register', JSON.stringify({ redirect_uris: [REDIRECT], client_name: 'Claude' }))
    expect(r.status).toBe(201)
    clientId = ((await r.json()) as any).client_id
  })
  it('صفحة الموافقة، كلمة سر خاطئة ثم صحيحة، ثم تبادل الرمز بـPKCE', async () => {
    const q = { response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz' }
    const page = await fetch(base + '/oauth/authorize?' + new URLSearchParams(q))
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('كلمة سر المالك')
    expect((await post('/oauth/authorize', new URLSearchParams({ ...q, password: 'wrong' }).toString(), { 'content-type': 'application/x-www-form-urlencoded' })).status).toBe(401)
    const ok = await post('/oauth/authorize', new URLSearchParams({ ...q, password: PASSWORD }).toString(), { 'content-type': 'application/x-www-form-urlencoded' })
    expect(ok.status).toBe(302)
    const loc = new URL(ok.headers.get('location')!)
    expect(loc.origin + loc.pathname).toBe(REDIRECT)
    expect(loc.searchParams.get('state')).toBe('xyz')
    const code = loc.searchParams.get('code')!
    const badPkce = await post('/oauth/token', new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: 'x'.repeat(43), client_id: clientId, redirect_uri: REDIRECT }).toString(), { 'content-type': 'application/x-www-form-urlencoded' })
    expect(badPkce.status).toBe(400)
    // الرمز استُهلك بالمحاولة الفاشلة: نعيد الدورة
    const ok2 = await post('/oauth/authorize', new URLSearchParams({ ...q, password: PASSWORD }).toString(), { 'content-type': 'application/x-www-form-urlencoded' })
    const code2 = new URL(ok2.headers.get('location')!).searchParams.get('code')!
    const t = await post('/oauth/token', new URLSearchParams({ grant_type: 'authorization_code', code: code2, code_verifier: verifier, client_id: clientId, redirect_uri: REDIRECT }).toString(), { 'content-type': 'application/x-www-form-urlencoded' })
    expect(t.status).toBe(200)
    const tok = (await t.json()) as any
    token = tok.access_token
    refresh = tok.refresh_token
    expect(token).toMatch(/^naa_/)
  })
  it('بلا رمز ⇒ 401 مع رابط البيانات الوصفية', async () => {
    const r = await rpc('tools/list', {}, 'naa_' + 'x'.repeat(40))
    expect(r.status).toBe(401)
  })
  it('تدوير رمز التحديث', async () => {
    const r = await post('/oauth/token', new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh }).toString(), { 'content-type': 'application/x-www-form-urlencoded' })
    expect(r.status).toBe(200)
    const again = await post('/oauth/token', new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh }).toString(), { 'content-type': 'application/x-www-form-urlencoded' })
    expect(again.status).toBe(400)
  })
})

describe('أدوات MCP عبر الموصل', () => {
  it('initialize و tools/list: أدوات الإدارة والدفعة، بلا أدوات بيانات التلميذ المباشرة', async () => {
    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude', version: '1' } })
    expect(init.body.result.serverInfo.name).toBe('nova-agent')
    const names: string[] = (await rpc('tools/list')).body.result.tools.map((t: any) => t.name)
    expect(names).toEqual([...MCP_TOOLS.map((t) => t.name), ...TEACHER_TOOLS.map((t) => t.name)])
    expect(names).toContain('get_review_batch')
    expect(names).toContain('send_replies_batch')
    expect(names).not.toContain('get_student_subscription')
    expect(names).not.toContain('activate_subscription')
  })
  it('دورة الإشراف كاملة: دفعة ⇒ ردود ⇒ صندوق الإرسال ⇒ سكوت الروبوت ⇒ سجل', async () => {
    await db.query(`UPDATE conversations SET awaiting_claude_since=now() WHERE external_user_id='U1'`)
    const batch = await call('get_review_batch', { limit: 10 })
    expect(batch.isError).toBe(false)
    const conv = batch.data.conversations[0]
    expect(conv).toMatchObject({ verified: true, messages: [{ from: 'user', text: 'شحال سعر الدورة السنوية؟' }] })
    expect(conv.studentSummary).toContain('أمين')
    expect(conv.studentSummary).not.toMatch(/0661234567/)

    const sent = await call('send_replies_batch', { replies: [{ conversationId: conv.id, text: 'الاشتراك السنوي 6900 دج مع الكتب والتوصيل.' }] })
    expect(sent.data).toEqual({ sent: 1, escalated: 0, failed: [] })
    const c = (await db.query<any>(`SELECT * FROM conversations WHERE id=$1`, [conv.id])).rows[0]
    expect(c.awaiting_claude_since).toBeNull()
    expect(c.human_took_over_at).toBeNull() // ردّ Claude لا يُسكت الرد الآلي (14 ديسمبر)
    expect((await db.query(`SELECT * FROM outbox WHERE conversation_id=$1 AND status='pending'`, [conv.id])).rows).toHaveLength(1)
    expect((await call('get_review_batch', {})).data.conversations).toHaveLength(0)

    const logs = (await db.query<any>(`SELECT tool, caller, outcome, provider_id FROM mcp_calls ORDER BY id`)).rows
    expect(logs.map((l) => l.tool)).toEqual(['get_review_batch', 'send_replies_batch', 'get_review_batch'])
    expect(logs.every((l) => l.caller === 'admin' && l.provider_id === 'claude_mcp' && l.outcome === 'ok')).toBe(true)
  })
  it('السعر من المنصة الحية عبر الموصل', async () => {
    expect((await call('get_course_price', { slug: 'arabe-3as' })).data.offers[0].amountDzd).toBe(6900)
  })
  it('طلب حساس ⇒ طلب موافقة فقط، يظهر في المعلّقة', async () => {
    const r = await call('request_admin_approval', { action: 'REFUND', reason: 'التلميذ يطلب استرجاع المبلغ' })
    expect(r.data.status).toBe('PENDING')
    expect((await call('get_pending_approvals')).data.approvals[0]).toMatchObject({ action: 'REFUND' })
  })
  it('ردّ عام على تعليق بمعطيات شخصية ⇒ مرفوض', async () => {
    const r = await call('reply_to_comment', { commentId: 'C1', text: 'اتصل بنا على 0550808122' })
    expect(r.isError).toBe(true)
  })
  it('مدخلات غير صحيحة ⇒ رفض مسجَّل', async () => {
    const r = await call('send_replies_batch', { replies: [] })
    expect(r.isError).toBe(true)
    const last = (await db.query<any>(`SELECT outcome, deny_reason FROM mcp_calls ORDER BY id DESC LIMIT 1`)).rows[0]
    expect(last).toMatchObject({ outcome: 'denied', deny_reason: 'INVALID_INPUT' })
  })
  it('إيقاف الرد الآلي كليًّا (زر الطوارئ) عبر الموصل', async () => {
    await call('pause_auto_reply', { scope: 'all' })
    expect((await db.query<any>(`SELECT value FROM settings WHERE key='kill_switch'`)).rows[0].value).toBe(true)
  })
  it('التقرير اليومي', async () => {
    const r = await call('get_daily_report')
    expect(r.isError).toBe(false)
    expect(r.data.conversations).toBeGreaterThanOrEqual(1)
  })
})

describe('ويب هوك تليغرام', () => {
  it('بلا سرّ أو بسرّ خاطئ ⇒ 401 ولا معالجة، وبالسرّ ⇒ 200', async () => {
    const post = (h: Record<string, string>) => fetch(`${base}/webhooks/telegram`, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify({ update_id: 1 }) })
    expect((await post({})).status).toBe(401)
    expect((await post({ 'x-telegram-bot-api-secret-token': 'wrong-secret-0123456789' })).status).toBe(401)
    expect(tgUpdates).toHaveLength(0)
    expect((await post({ 'x-telegram-bot-api-secret-token': TG_SECRET })).status).toBe(200)
    expect(tgUpdates).toEqual([{ update_id: 1 }])
  })
})
