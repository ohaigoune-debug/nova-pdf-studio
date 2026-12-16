import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAdminApi } from '../src/admin/api.js'
import { ADMIN_PAGE } from '../src/admin/web.js'
import { DbLedger } from '../src/ai/ledger.js'
import { createDb, type Db } from '../src/db/index.js'
import { createHttpServer } from '../src/http.js'
import { dbCallLogger, makeBackend } from '../src/mcp/backend.js'
import { createMcp, MCP_TOOLS } from '../src/mcp/server.js'
import type { PlatformClient } from '../src/platform/client.js'
import { runTeacherTool, TEACHER_TOOLS } from '../src/teacher/mcp.js'
import { fakePlatform } from './teacher-fake-platform.js'

const PW = 'owner-pass-123456'
const GOOD = 'التشبيه البليغ يُذكر فيه المشبه والمشبه به فقط، أما الاستعارة فيُحذف فيها أحد الطرفين.'
let db: Db
let server: Server
let base: string
let token: string
let p: ReturnType<typeof fakePlatform>
const platform: PlatformClient = { call: async () => ({}), grantStatus: async () => ({ verified: false, expiresAt: null }) }
const call = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(`${base}/admin/api/${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, body: (await r.json()) as any }
}
const tool = async (name: string, args: unknown = {}) => JSON.parse(((await runTeacherTool({ db, platform: p.client }, name, args)) as any).content[0].text)

beforeAll(async () => {
  db = await createDb('pglite://memory')
  p = fakePlatform()
  const teacher = { db, platform: p.client }
  const mcp = createMcp(db, makeBackend(db, platform), dbCallLogger(db), { publicUrl: 'https://agent.madrasadz.com', ownerPassword: PW, teacher })
  const admin = createAdminApi({ db, platform, ownerPassword: PW, engine: { ledger: new DbLedger(db), keyFor: () => undefined, breakers: new Map() }, teacher })
  server = createHttpServer({ db, mcp, admin, adminPage: ADMIN_PAGE, meta: { appId: '1', appSecret: 's', verifyToken: 'v' }, platformHealth: async () => ({ ok: true, message: 'ok' }) })
  await new Promise<void>((r) => server.listen(0, r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const r = await fetch(`${base}/admin/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PW }) })
  token = ((await r.json()) as any).token
}, 60_000)
afterAll(async () => {
  server.close()
  await db.close()
})

describe('تبويب «أستاذ نوفا الذكي» داخل Nova Agent', () => {
  it('أدوات teacher_* لا تتصادم مع أدوات خدمة الزبائن', () => {
    const names = new Set(MCP_TOOLS.map((t) => t.name))
    for (const t of TEACHER_TOOLS) {
      expect(t.name.startsWith('teacher_')).toBe(true)
      expect(names.has(t.name)).toBe(false)
    }
  })

  it('مزامنة ⇒ Claude يجيب مسودة ⇒ المالك يعدّلها وينشرها من التطبيق، ويجيب بنفسه، ويتجاهل', async () => {
    p.add('ما الفرق بين التشبيه البليغ والاستعارة؟')
    p.add('هل الكناية صورة بيانية؟', { student: 'sara' })
    p.add('علاش حذف المشبه؟', { student: 'ali' })
    expect((await call('POST', 'teacher/sync')).body.inserted).toBe(3)

    const batch = await tool('teacher_get_pending_questions')
    expect(batch.count).toBe(3)
    const [q1] = batch.questions
    expect((await tool('teacher_submit_answer', { questionId: q1.questionId, answer: GOOD, confidence: 'high', basis: 'ملخص الصورة البيانية' })).state).toBe('draft')
    expect(p.calls.some((c) => c.tool === 'publish_reply')).toBe(false)

    const drafts = (await call('GET', 'teacher/questions?filter=drafts')).body.questions
    expect(drafts).toHaveLength(1)
    expect(drafts[0].answer.text).toBe(GOOD)
    const edited = `${GOOD} مثال: «العلم نور».`
    expect((await call('POST', `teacher/questions/${drafts[0].id}/publish`, { text: edited })).status).toBe(200)
    const pub = p.calls.find((c) => c.tool === 'publish_reply')!
    expect(pub.input).toMatchObject({ reply: edited, author: 'NOVA_TEACHER' })

    const waiting = (await call('GET', 'teacher/questions?filter=waiting')).body.questions
    expect(waiting).toHaveLength(2)
    expect((await call('POST', `teacher/questions/${waiting[0].id}/answer`, { text: 'نعم، الكناية من الصور البيانية الثلاث مع التشبيه والاستعارة.' })).status).toBe(200)
    expect(p.calls.filter((c) => c.tool === 'publish_reply').at(-1)!.input.author).toBe('TEACHER')
    expect((await call('POST', `teacher/questions/${waiting[1].id}/ignore`)).status).toBe(200)

    const s = (await call('GET', 'teacher')).body
    expect(s.enabled).toBe(true)
    expect(s.stats.answered).toBe(2)
  })

  it('تفعيل النشر التلقائي يتطلب كلمة السر', async () => {
    expect((await call('PUT', 'teacher/settings', { autoPublish: true })).status).toBe(403)
    const r = await call('PUT', 'teacher/settings', { autoPublish: true, password: PW })
    expect(r.body.settings.autoPublish).toBe(true)
    expect((await call('PUT', 'teacher/settings', { autoPublish: false, teachingGuide: 'أجب بالفصحى المبسطة' })).body.settings).toMatchObject({ autoPublish: false, teachingGuide: 'أجب بالفصحى المبسطة' })
  })

  it('بلا مفتاح بوابة الأستاذ: الأدوات ترجع خطأ واضحًا', async () => {
    const r = (await runTeacherTool(null, 'teacher_get_pending_questions', {})) as any
    expect(r.isError).toBe(true)
    expect(JSON.parse(r.content[0].text).error).toBe('TEACHER_DISABLED')
  })
})
