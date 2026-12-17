import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAdminApi } from '../src/admin/api.js'
import { ADMIN_PAGE } from '../src/admin/web.js'
import { DbLedger } from '../src/ai/ledger.js'
import { createDb, type Db } from '../src/db/index.js'
import { createHttpServer } from '../src/http.js'
import { ingestEvents } from '../src/ingest.js'
import { dbCallLogger, makeBackend } from '../src/mcp/backend.js'
import { createMcp } from '../src/mcp/server.js'
import type { PlatformClient } from '../src/platform/client.js'
import { normalize, searchFaq, similarity } from '../src/kb/index.js'
import { processReply } from '../src/worker.js'

const PW = 'owner-pass-123456'
let db: Db
let server: Server
let base: string
let token: string
const platform: PlatformClient = {
  call: async () => {
    throw Object.assign(new Error('x'), { code: 'GATEWAY_DISABLED', status: 503 })
  },
  grantStatus: async () => ({ verified: false, expiresAt: null })
}

const call = async (method: string, path: string, body?: unknown, auth = true) => {
  const r = await fetch(`${base}/admin/api/${path}`, { method, headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, body: (await r.json()) as any }
}

beforeAll(async () => {
  db = await createDb('pglite://memory')
  await db.query(`INSERT INTO settings (key, value) VALUES ('reply.mode', '"auto"') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`)
  const ledger = new DbLedger(db)
  const backend = makeBackend(db, platform)
  const mcp = createMcp(db, backend, dbCallLogger(db), { publicUrl: 'https://agent.madrasadz.com', ownerPassword: PW })
  const admin = createAdminApi({ db, platform, ownerPassword: PW, engine: { ledger, keyFor: () => undefined, breakers: new Map() } })
  server = createHttpServer({ db, mcp, admin, adminPage: ADMIN_PAGE, meta: { appId: '1', appSecret: 's', verifyToken: 'v' }, platformHealth: async () => ({ ok: false, message: 'x (GATEWAY_DISABLED 503)' }) })
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await ingestEvents(db, [{ kind: 'message', channel: 'instagram', idempotencyKey: 'instagram:msg:a1', pageOrIgId: 'IG', senderId: 'S1', text: 'وقتاش يبدا البث المباشر؟', attachments: [], at: new Date() }])
}, 60_000)
afterAll(async () => {
  server.close()
  await db.close()
})

describe('الدخول', () => {
  it('كلمة سر خاطئة ⇒ 401، صحيحة ⇒ رمز، وبلا رمز ⇒ 401', async () => {
    expect((await call('POST', 'login', { password: 'nope-nope' }, false)).status).toBe(401)
    const r = await call('POST', 'login', { password: PW }, false)
    expect(r.status).toBe(200)
    token = r.body.token
    expect(token).toMatch(/^nad_/)
    expect((await call('GET', 'dashboard', undefined, false)).status).toBe(401)
  })
})

describe('لوحة التحكم والمحادثات', () => {
  it('الإحصائيات، وسبب تعطّل المنصة ظاهر', async () => {
    const r = await call('GET', 'dashboard')
    expect(r.status).toBe(200)
    expect(r.body.today.messages).toBe(1)
    expect(r.body.platform).toMatchObject({ ok: false })
    expect(r.body.platform.message).toContain('GATEWAY_DISABLED')
    expect(r.body.week).toHaveLength(7)
  })
  it('القائمة، التفاصيل، الرد اليدوي يُسكت الروبوت، والإيقاف', async () => {
    const list = await call('GET', 'conversations?filter=all')
    const c = list.body.conversations[0]
    expect(c).toMatchObject({ channel: 'instagram', lastText: 'وقتاش يبدا البث المباشر؟' })
    expect((await call('POST', `conversations/${c.id}/reply`, { text: 'البث يوم السبت 20:00' })).status).toBe(200)
    const d = await call('GET', `conversations/${c.id}`)
    expect(d.body.messages.map((m: any) => m.author)).toEqual(['user', 'staff'])
    expect((await db.query<any>(`SELECT human_took_over_at FROM conversations WHERE id=$1`, [c.id])).rows[0].human_took_over_at).not.toBeNull()
    await call('POST', `conversations/${c.id}/pause`, { paused: true })
    expect((await call('GET', `conversations/${c.id}`)).body.conversation.autoReplyPaused).toBe(true)
  })
  it('البحث والتصفية', async () => {
    expect((await call('GET', 'conversations?filter=human')).body.conversations).toHaveLength(0)
    expect((await call('GET', 'conversations?filter=all&q=البث')).body.conversations).toHaveLength(1)
    expect((await call('GET', 'conversations?filter=all&q=غيرموجود')).body.conversations).toHaveLength(0)
  })
})

describe('الموافقات والعمليات الحساسة', () => {
  it('البتّ يحتاج كلمة السر في الطلب نفسه', async () => {
    const a = (await db.query<{ id: string }>(`INSERT INTO approvals (action, reason, requested_by) VALUES ('REFUND','يطلب استرجاع','agent_auto') RETURNING id`)).rows[0]!
    expect((await call('GET', 'approvals?status=PENDING')).body.approvals[0]).toMatchObject({ actionLabel: 'استرجاع مبلغ' })
    expect((await call('POST', `approvals/${a.id}/decide`, { decision: 'APPROVED' })).status).toBe(403)
    expect((await call('POST', `approvals/${a.id}/decide`, { decision: 'APPROVED', password: 'wrong-pass' })).status).toBe(403)
    expect((await call('POST', `approvals/${a.id}/decide`, { decision: 'APPROVED', password: PW })).status).toBe(200)
    expect((await call('POST', `approvals/${a.id}/decide`, { decision: 'REJECTED', password: PW })).status).toBe(409)
  })
  it('المحركات: تبديل فوري بلا تأكيد، وتفعيل المدفوع/اعتماده يحتاجان كلمة السر', async () => {
    const v = await call('PUT', 'engines', { primary: 'ollama-qwen', fallback: 'claude-mcp' })
    expect(v.body.primary).toBe('ollama-qwen')
    expect((await call('PUT', 'engines', { paidEnabled: true })).status).toBe(403)
    expect((await call('PUT', 'engines', { approvePaid: ['openai'] })).status).toBe(403)
    const ok = await call('PUT', 'engines', { paidEnabled: true, approvePaid: ['openai'], password: PW })
    expect(ok.body.paidEnabled).toBe(true)
    expect(ok.body.providers.find((p: any) => p.id === 'openai').paidApproved).toBe(true)
    expect((await call('PUT', 'engines', { paidEnabled: false })).body.paidEnabled).toBe(false)
    expect((await call('PUT', 'engines', { primary: 'غير-موجود' })).status).toBe(400)
    const audit = (await call('GET', 'audit')).body.audit.map((a: any) => a.action)
    expect(audit).toContain('ai.engines.approve_paid')
  })
  it('اختبار الاتصال: المدفوع غير المعتمد لا يُرسل شيئًا', async () => {
    await call('PUT', 'engines', { revokePaid: ['openai'] })
    expect((await call('POST', 'engines/openai/test')).body).toMatchObject({ ok: false, billed: false })
  })
  it('زر الإيقاف الفوري', async () => {
    await call('POST', 'killswitch', { on: true })
    expect((await call('GET', 'dashboard')).body.killSwitch).toBe(true)
    await call('POST', 'killswitch', { on: false })
  })
})

describe('قاعدة المعرفة', () => {
  it('التطبيع العربي والتشابه', () => {
    expect(normalize('الإشْتِراكُ السنويّة؟')).toBe('الاشتراك السنويه')
    expect(similarity('وقتاش يبدا البث المباشر؟', 'وقتاش يبدا البث المباشر')).toBe(1)
    expect(similarity('كيفاش نفعل الدورة بالكود', 'وقتاش يبدا البث')).toBeLessThan(0.3)
  })
  it('سؤال متكرر معتمد ⇒ يجيب العامل دون أي محرك', async () => {
    const add = await call('POST', 'kb', { kind: 'faq', title: 'وقتاش يبدا البث المباشر؟', questions: 'وقتاش يبدا البث المباشر؟\nمتى الحصة المباشرة', answer: 'الحصص المباشرة كل سبت على 20:00 داخل المنصة.', status: 'approved' })
    expect(add.status).toBe(200)
    expect((await searchFaq(db, 'متى الحصة المباشرة؟'))!.score).toBeGreaterThan(0.9)
    await ingestEvents(db, [{ kind: 'message', channel: 'facebook', idempotencyKey: 'facebook:msg:k1', pageOrIgId: 'P', senderId: 'K1', text: 'متى الحصة المباشرة؟', attachments: [], at: new Date() }])
    const conv = (await db.query<{ id: string }>(`SELECT id FROM conversations WHERE external_user_id='K1'`)).rows[0]!
    const r = await processReply({ conversationId: conv.id, idempotencyKey: 'facebook:msg:k1' }, { db, platform, engine: { ledger: new DbLedger(db), backend: makeBackend(db, platform), logger: dbCallLogger(db), keyFor: () => undefined, breakers: new Map() } })
    expect(r).toBe('kb')
    expect((await db.query<any>(`SELECT text, tier FROM messages WHERE author='bot'`)).rows[0]).toEqual({ text: 'الحصص المباشرة كل سبت على 20:00 داخل المنصة.', tier: 'kb' })
    expect((await call('GET', 'kb')).body.documents).toHaveLength(1)
  })
  it('السعر لا يُجاب من قاعدة المعرفة حتى لو طابق', async () => {
    await call('POST', 'kb', { kind: 'faq', title: 'شحال سعر الدورة؟', answer: 'سعر قديم', status: 'approved' })
    await ingestEvents(db, [{ kind: 'message', channel: 'facebook', idempotencyKey: 'facebook:msg:k2', pageOrIgId: 'P', senderId: 'K2', text: 'شحال سعر الدورة؟', attachments: [], at: new Date() }])
    const conv = (await db.query<{ id: string }>(`SELECT id FROM conversations WHERE external_user_id='K2'`)).rows[0]!
    const r = await processReply({ conversationId: conv.id, idempotencyKey: 'facebook:msg:k2' }, { db, platform, engine: { ledger: new DbLedger(db), backend: makeBackend(db, platform), logger: dbCallLogger(db), keyFor: () => undefined, breakers: new Map() } })
    expect(r).not.toBe('kb')
  })
})

describe('الصفحات', () => {
  it('/admin تخدم اللوحة، و/health يبيّن سبب تعطّل المنصة دون أسرار', async () => {
    const p = await fetch(`${base}/admin`)
    expect(p.status).toBe(200)
    expect(await p.text()).toContain('NOVA AGENT')
    const h = (await (await fetch(`${base}/health`)).json()) as any
    expect(h.platform).toEqual({ ok: false, detail: 'GATEWAY_DISABLED 503' })
  })
})
