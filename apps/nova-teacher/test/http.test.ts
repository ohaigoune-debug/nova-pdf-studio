import { createHash, randomBytes } from 'node:crypto'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAdminApi, platformHealth } from '../src/admin/api.js'
import { ADMIN_PAGE } from '../src/admin/web.js'
import { syncOnce } from '../src/core/sync.js'
import { createDb, type Db } from '../src/db/index.js'
import { createHttpServer } from '../src/http.js'
import { createMcp } from '../src/mcp/server.js'
import { fakePlatform } from './fake-platform.js'

const PASSWORD = 'owner-pass-123'
let db: Db
let server: Server
let base: string
let p: ReturnType<typeof fakePlatform>
let mcpToken = ''
let adminToken = ''

beforeAll(async () => {
  db = await createDb('pglite://memory')
  p = fakePlatform()
  const mcp = createMcp(db, p.client, { publicUrl: 'https://teacher.madrasadz.com', ownerPassword: PASSWORD })
  const admin = createAdminApi({ db, platform: p.client, ownerPassword: PASSWORD, syncNow: () => syncOnce(db, p.client), apiKeyPresent: false })
  server = createHttpServer({ db, mcp, admin, adminPage: ADMIN_PAGE, platformHealth: () => platformHealth(p.client) })
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  server.close()
  await db.close()
})

const rpc = async (method: string, params: unknown = {}, id = 1) => {
  const r = await fetch(`${base}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${mcpToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) })
  return (await r.json()) as any
}
const call = async (name: string, args: unknown = {}) => JSON.parse((await rpc('tools/call', { name, arguments: args })).result.content[0].text)
const admin = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(`${base}/admin/api/${path}`, { method, headers: { 'content-type': 'application/json', ...(adminToken ? { authorization: `Bearer ${adminToken}` } : {}) }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, data: (await r.json()) as any }
}

describe('موصل Claude (OAuth + MCP)', () => {
  it('ربط Claude بكلمة سر المالك (PKCE) ثم سرد الأدوات السبع', async () => {
    expect((await fetch(`${base}/mcp`, { method: 'POST', body: '{}' })).status).toBe(401)
    const reg = (await (await fetch(`${base}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], client_name: 'Claude' }) })).json()) as any
    const verifier = randomBytes(40).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const form = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_challenge: challenge, code_challenge_method: 'S256', state: 's1', password: 'wrong' })
    expect((await fetch(`${base}/oauth/authorize`, { method: 'POST', body: form, redirect: 'manual' })).status).toBe(401)
    form.set('password', PASSWORD)
    const auth = await fetch(`${base}/oauth/authorize`, { method: 'POST', body: form, redirect: 'manual' })
    const code = new URL(auth.headers.get('location')!).searchParams.get('code')!
    const tok = (await (await fetch(`${base}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: reg.client_id }) })).json()) as any
    mcpToken = tok.access_token
    expect(mcpToken).toMatch(/^nta_/)
    const init = await rpc('initialize', { protocolVersion: '2025-06-18' })
    expect(init.result.serverInfo.name).toBe('nova-teacher')
    expect(init.result.instructions).toContain('لا تخترع')
    const names = (await rpc('tools/list')).result.tools.map((t: any) => t.name)
    expect(names).toEqual(['get_pending_questions', 'get_question_context', 'get_student_context', 'submit_answer', 'submit_batch_answers', 'flag_question', 'get_statistics'])
  })

  it('جولة كاملة عبر HTTP كما تفعلها المهمة المجدولة', async () => {
    p.add('ما الفرق بين التشبيه البليغ والاستعارة؟')
    p.add('شكرا جزيلا')
    await syncOnce(db, p.client)
    const batch = await call('get_pending_questions')
    expect(batch.count).toBe(1)
    const r = await call('submit_batch_answers', { answers: [{ questionId: batch.questions[0].questionId, answer: 'التشبيه البليغ يُذكر فيه الطرفان، والاستعارة يُحذف فيها أحدهما.', confidence: 'high', basis: 'ملخص البلاغة' }] })
    expect(r.succeeded).toBe(1)
    expect((await call('get_statistics')).drafts).toBe(1)
  })
})

describe('صورة التلميذ', () => {
  it('تعليق بصورة فقط لا يُتجاهل، ويصل Claude ككتلة image في get_question_context', async () => {
    p.add('صورة مرفقة', { image: true })
    await syncOnce(db, p.client)
    const batch = await call('get_pending_questions')
    expect(batch.questions[0].hasImage).toBe(true)
    const res = await rpc('tools/call', { name: 'get_question_context', arguments: { questionId: batch.questions[0].questionId } })
    const blocks = res.result.content
    expect(blocks[1]).toEqual({ type: 'image', data: Buffer.from('fake-jpeg-bytes').toString('base64'), mimeType: 'image/jpeg' })
    await call('flag_question', { questionId: batch.questions[0].questionId, reason: 'NEEDS_TEACHER' })
  })
})

describe('لوحة التحكم', () => {
  it('الصفحة تُخدم، والدخول بكلمة السر، والرئيسية تعرض الاتصال والإحصاءات', async () => {
    const page = await fetch(`${base}/admin`)
    expect(await page.text()).toContain('NOVA Teacher')
    expect((await admin('GET', 'dashboard')).status).toBe(401)
    expect((await admin('POST', 'login', { password: 'nope' })).status).toBe(403)
    adminToken = (await admin('POST', 'login', { password: PASSWORD })).data.token
    const d = (await admin('GET', 'dashboard')).data
    expect(d.mcp.state).toBe('connected')
    expect(d.platform.ok).toBe(true)
    expect(d.stats.drafts).toBe(1)
    expect(d.settings.autoPublish).toBe(false)
  })

  it('اعتماد المسودة ينشرها، والتعديل يُحدّث المنصة، والحذف يسحبها بكلمة السر', async () => {
    const drafts = (await admin('GET', 'questions?view=drafts')).data.questions
    expect(drafts).toHaveLength(1)
    const ans = drafts[0].answer
    await admin('POST', `answers/${ans.id}/publish`)
    expect(p.comments[0]!.replyAuthor).toBe('NOVA_TEACHER')
    await admin('PUT', `answers/${ans.id}`, { body: 'صيغة معدّلة للإجابة نفسها.' })
    expect(p.comments[0]!.reply).toBe('صيغة معدّلة للإجابة نفسها.')
    expect((await admin('DELETE', `answers/${ans.id}`, {})).status).toBe(403)
    expect((await admin('DELETE', `answers/${ans.id}`, { password: PASSWORD })).status).toBe(200)
    expect(p.comments[0]!.reply).toBeNull()
    const att = (await admin('GET', 'questions?view=attention')).data.questions
    expect(att.some((x: any) => x.reason === 'حُذفت الإجابة من اللوحة')).toBe(true)
  })

  it('المالك يجيب بنفسه عن سؤال محال، وتفعيل النشر التلقائي يتطلب كلمة السر', async () => {
    const q = (await admin('GET', 'questions?view=attention')).data.questions.find((x: any) => x.reason === 'حُذفت الإجابة من اللوحة')
    const r = await admin('POST', `questions/${q.id}/answer`, { body: 'جواب الأستاذ نفسه', author: 'TEACHER' })
    expect(r.data.state).toBe('published')
    expect(p.comments[0]!.replyAuthor).toBe('TEACHER')
    expect((await admin('PUT', 'settings', { autoPublish: true })).status).toBe(403)
    expect((await admin('PUT', 'settings', { autoPublish: true, password: PASSWORD })).data.settings.autoPublish).toBe(true)
    expect((await admin('PUT', 'settings', { engine: 'claude_api', password: PASSWORD })).data.error).toBe('no_api_key')
    expect((await admin('GET', 'scopes')).data.subjects).toHaveLength(2)
    expect((await admin('GET', 'runs')).data.runs.length).toBeGreaterThan(0)
    const withImg = (await admin('GET', 'questions?view=attention')).data.questions.find((x: any) => x.hasImage)
    expect((await admin('GET', `questions/${withImg.id}/image`)).data.mimeType).toBe('image/jpeg')
  })
})
