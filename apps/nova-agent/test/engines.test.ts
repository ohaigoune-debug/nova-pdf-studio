import { describe, expect, it } from 'vitest'
import { applyEngineSettings, AdminError, enginesView, stopAllPaid, testConnection } from '../src/ai/admin.js'
import { createProvider } from '../src/ai/adapters.js'
import { MemoryLedger, providerChain, respond, type EngineDeps } from '../src/ai/engine.js'
import { toolSpecsFor } from '../src/ai/schema.js'
import { DEFAULT_ENGINE_SETTINGS, engineSettingsSchema, type EngineSettings } from '../src/ai/settings.js'
import type { ProviderConfig, Turn } from '../src/ai/types.js'
import type { McpCallLog } from '../src/mcp/executor.js'
import type { CallContext } from '../src/policy/authorize.js'
import type { CircuitBreaker } from '../src/router/router.js'

const CONV = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const STUDENT = '11111111-1111-4111-8111-111111111111'
const now = new Date('2026-12-13T18:00:00Z')
const ctx: CallContext = { caller: 'agent_auto', conversationId: CONV, grant: { grantId: 'g', studentId: STUDENT, conversationId: CONV, expiresAt: new Date(now.getTime() + 600_000) }, now }

type Seen = { url: string; headers: Record<string, string>; body: any }
/** خادم وهمي: يسجّل الطلبات ويرد حسب المحرك */
function fakeFetch(handler: (s: Seen) => { status?: number; json: unknown }) {
  const seen: Seen[] = []
  const f = (async (url: string, init: RequestInit) => {
    const s = { url: String(url), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) }
    seen.push(s)
    const r = handler(s)
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200 })
  }) as unknown as typeof fetch
  return { f, seen }
}

const cfg = (kind: ProviderConfig['kind'], extra: Partial<ProviderConfig> = {}): ProviderConfig => ({ id: kind, kind, label: kind, model: 'm', enabled: true, paid: kind !== 'ollama' && kind !== 'claude_mcp', paidApprovedAt: now.toISOString(), inputUsdPerMTok: 1, outputUsdPerMTok: 2, apiKey: 'k', ...extra })
const req = { system: 'sys', turns: [{ role: 'user', text: 'شحال السعر؟' }] as Turn[], tools: toolSpecsFor('agent_auto'), maxTokens: 100 }

describe('المحوّلات تطابق الواجهات الرسمية', () => {
  it('Anthropic', async () => {
    const { f, seen } = fakeFetch(() => ({ json: { content: [{ type: 'tool_use', id: 't1', name: 'get_course_price', input: { slug: 'ar' } }], usage: { input_tokens: 10, output_tokens: 3 } } }))
    const r = await createProvider(cfg('anthropic'), f)!.chat(req)
    expect(seen[0]!.url).toBe('https://api.anthropic.com/v1/messages')
    expect(seen[0]!.headers['x-api-key']).toBe('k')
    expect(seen[0]!.body.tools[0]).toHaveProperty('input_schema')
    expect(r.toolCalls[0]).toEqual({ id: 't1', name: 'get_course_price', args: { slug: 'ar' } })
  })
  it.each(['openai', 'deepseek', 'ollama'] as const)('%s (واجهة OpenAI)', async (kind) => {
    const { f, seen } = fakeFetch(() => ({ json: { choices: [{ message: { content: null, tool_calls: [{ id: 'c1', function: { name: 'get_course_price', arguments: '{"slug":"ar"}' } }] } }], usage: { prompt_tokens: 7, completion_tokens: 2 } } }))
    const r = await createProvider(cfg(kind, kind === 'ollama' ? { apiKey: undefined } : {}), f)!.chat(req)
    expect(seen[0]!.url).toBe({ openai: 'https://api.openai.com/v1/chat/completions', deepseek: 'https://api.deepseek.com/chat/completions', ollama: 'http://ollama:11434/v1/chat/completions' }[kind])
    expect(seen[0]!.body.messages[0]).toEqual({ role: 'system', content: 'sys' })
    expect(seen[0]!.body.tools[0].type).toBe('function')
    if (kind === 'ollama') expect(seen[0]!.headers.authorization).toBeUndefined()
    else expect(seen[0]!.headers.authorization).toBe('Bearer k')
    expect(r.toolCalls[0]!.args).toEqual({ slug: 'ar' })
    expect(r.usage).toEqual({ inputTokens: 7, outputTokens: 2 })
  })
  it('Gemini', async () => {
    const { f, seen } = fakeFetch(() => ({ json: { candidates: [{ content: { parts: [{ text: 'السعر من الكتالوج' }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 4 } } }))
    const r = await createProvider(cfg('gemini', { model: 'gem-x' }), f)!.chat({ ...req, tools: toolSpecsFor('agent_auto', 'gemini') })
    expect(seen[0]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gem-x:generateContent')
    expect(seen[0]!.headers['x-goog-api-key']).toBe('k')
    expect(JSON.stringify(seen[0]!.body.tools)).not.toContain('additionalProperties')
    expect(r.text).toBe('السعر من الكتالوج')
  })
  it('Claude عبر MCP ليس نداءً آليًا', () => expect(createProvider(cfg('claude_mcp'))).toBeNull())
})

describe('MCP مركزي: كل المحركات ترى الأدوات نفسها حسب الصلاحية', () => {
  it('الروبوت لا يرى أدوات الموظفين، والتعليق العام لا يرى الأدوات الشخصية', () => {
    const names = toolSpecsFor('agent_auto').map((t) => t.name)
    expect(names).toContain('get_student_subscription')
    expect(names).not.toContain('send_social_reply')
    expect(toolSpecsFor('agent_auto', 'standard', { publicSurface: true }).map((t) => t.name)).not.toContain('get_student_subscription')
  })
})

function deps(settings: EngineSettings, f: typeof fetch, logs: McpCallLog[] = [], backendData: Record<string, unknown> = {}): EngineDeps {
  return {
    settings,
    ledger: new MemoryLedger(() => now),
    backend: { call: async (tool) => backendData[tool] ?? { offers: [{ productId: 'p1', label: 'سنوي', amountDzd: 6900, includesBook: true, source: 'live' }] } },
    logger: { log: (e) => void logs.push(e) },
    keyFor: () => 'k',
    breakers: new Map<string, CircuitBreaker>(),
    fetchImpl: f,
    now: () => now
  }
}

function settings(over: Partial<EngineSettings> = {}): EngineSettings {
  return engineSettingsSchema.parse({
    ...DEFAULT_ENGINE_SETTINGS,
    providers: DEFAULT_ENGINE_SETTINGS.providers.map((p) => (p.id === 'ollama-qwen' ? { ...p, enabled: true } : p.id === 'claude-api' ? { ...p, enabled: true, paidApprovedAt: now.toISOString(), inputUsdPerMTok: 3, outputUsdPerMTok: 15 } : p)),
    ...over
  })
}

const input = (intent: 'general' | 'sales' = 'sales') => ({ turns: [{ role: 'user', text: 'شحال الاشتراك السنوي؟' }] as Turn[], intent, ctx })

describe('الأولوية: Claude MCP ← محلي ← API بعد الموافقة', () => {
  it('الافتراضي: الرسالة تنتظر إشراف Claude عبر MCP ولا تُرسل لأي API', async () => {
    const { f, seen } = fakeFetch(() => ({ json: {} }))
    const r = await respond(input(), deps(settings(), f))
    expect(r.type).toBe('deferred_to_claude_mcp')
    expect(seen).toHaveLength(0)
  })
  it('بعد مهلة Claude ⇒ Ollama المحلي، ويكمل بأداة MCP حقيقية', async () => {
    let n = 0
    const { f, seen } = fakeFetch(() =>
      n++ === 0
        ? { json: { choices: [{ message: { content: null, tool_calls: [{ id: 'c1', function: { name: 'get_course_price', arguments: '{"slug":"ar-3as"}' } }] } }] } }
        : { json: { choices: [{ message: { content: 'الاشتراك السنوي 6900 دج.' } }] } }
    )
    const logs: McpCallLog[] = []
    const r = await respond({ ...input(), claudeMcpPendingSince: new Date(now.getTime() - 31 * 60_000) }, deps(settings(), f, logs))
    expect(r).toMatchObject({ type: 'reply', providerId: 'ollama-qwen', text: 'الاشتراك السنوي 6900 دج.' })
    expect(seen.every((s) => s.url.startsWith('http://ollama'))).toBe(true)
    expect(logs[0]).toMatchObject({ tool: 'get_course_price', outcome: 'ok', providerId: 'ollama-qwen' })
  })
})

describe('المدفوع لا يعمل تلقائيًا', () => {
  const paidPrimary = (over: Partial<EngineSettings> = {}) => settings({ primary: 'claude-api', fallback: 'ollama-qwen', ...over })
  it('المفتاح العام مطفأ ⇒ لا نداء للمدفوع، ينتقل للمحلي', async () => {
    const { f, seen } = fakeFetch(() => ({ json: { choices: [{ message: { content: 'مرحبا' } }] } }))
    const r = await respond(input('general'), deps(paidPrimary({ paidEnabled: false }), f))
    expect(r).toMatchObject({ type: 'reply', providerId: 'ollama-qwen' })
    expect(r.tried[0]).toEqual({ id: 'claude-api', skipped: 'paid_off' })
    expect(seen.some((s) => s.url.includes('anthropic'))).toBe(false)
  })
  it('مفعّل لكن غير معتمد ⇒ لا نداء', async () => {
    const s = paidPrimary({ paidEnabled: true })
    s.providers.find((p) => p.id === 'claude-api')!.paidApprovedAt = null
    const { f, seen } = fakeFetch(() => ({ json: { choices: [{ message: { content: 'ok' } }] } }))
    const r = await respond(input('general'), deps(s, f))
    expect(r.tried[0]).toEqual({ id: 'claude-api', skipped: 'paid_not_approved' })
    expect(seen.some((x) => x.url.includes('anthropic'))).toBe(false)
  })
  it('بلوغ السقف اليومي ⇒ المحلي', async () => {
    const { f } = fakeFetch(() => ({ json: { choices: [{ message: { content: 'ok' } }] } }))
    const d = deps(paidPrimary({ paidEnabled: true, dailyCapUsd: 1 }), f)
    d.ledger.record('claude-api', 0, 0, 1.2)
    const r = await respond(input('general'), d)
    expect(r.tried[0]).toEqual({ id: 'claude-api', skipped: 'daily_cap' })
    expect(r).toMatchObject({ providerId: 'ollama-qwen' })
  })
  it('التحويل غير مسموح مسبقًا ⇒ موظف بدل الاحتياطي', async () => {
    const { f, seen } = fakeFetch(() => ({ json: {} }))
    const r = await respond(input('general'), deps(paidPrimary({ paidEnabled: false, failoverAllowed: false }), f))
    expect(r.type).toBe('human')
    expect(seen).toHaveLength(0)
  })
})

describe('التحويل عند العطل مع حفظ السياق', () => {
  it('المحرك الرئيسي يتعطل بعد أداة ⇒ الاحتياطي يكمل ويرى نتيجة الأداة', async () => {
    const s = settings({ primary: 'claude-api', fallback: 'ollama-qwen', paidEnabled: true })
    let anthropicCalls = 0
    const { f, seen } = fakeFetch((x) => {
      if (x.url.includes('anthropic')) {
        anthropicCalls++
        return anthropicCalls === 1 ? { json: { content: [{ type: 'tool_use', id: 't1', name: 'get_course_price', input: { slug: 'ar-3as' } }], usage: { input_tokens: 100, output_tokens: 20 } } } : { status: 529, json: { error: 'overloaded' } }
      }
      return { json: { choices: [{ message: { content: 'السنوي 6900 دج' } }] } }
    })
    const d = deps(s, f)
    const r = await respond(input(), d)
    expect(r).toMatchObject({ type: 'reply', providerId: 'ollama-qwen' })
    const ollamaReq = seen.find((x) => x.url.includes('ollama'))!.body.messages
    expect(ollamaReq.some((m: any) => m.role === 'tool' && m.content.includes('6900'))).toBe(true)
    expect(d.ledger.spentUsd('day', 'claude-api')).toBeCloseTo((100 * 3 + 20 * 15) / 1e6)
  })
  it('محرك لكل نوع استفسار', () => {
    expect(providerChain(settings({ intentRoutes: { tech_support: 'ollama-llama' } }), 'tech_support')[0]).toBe('ollama-llama')
    expect(providerChain(settings(), 'general')).toEqual(['claude-mcp', 'ollama-qwen'])
  })
})

describe('الصلاحيات نفسها مع كل محرك', () => {
  it('نموذج يحاول قراءة تلميذ آخر ⇒ الأداة ترفض والمنصة لا تُستدعى', async () => {
    let n = 0
    const { f } = fakeFetch(() =>
      n++ === 0 ? { json: { choices: [{ message: { content: null, tool_calls: [{ id: 'c1', function: { name: 'get_student_orders', arguments: '{"studentId":"22222222-2222-4222-8222-222222222222"}' } }] } }] } } : { json: { choices: [{ message: { content: 'لا أستطيع.' } }] } }
    )
    const logs: McpCallLog[] = []
    const d = deps(settings({ primary: 'ollama-qwen', fallback: null }), f, logs)
    let platformCalled = false
    d.backend = { call: async () => ((platformCalled = true), {}) }
    await respond(input('general'), d)
    expect(platformCalled).toBe(false)
    expect(logs[0]).toMatchObject({ tool: 'get_student_orders', outcome: 'denied', denyReason: 'INVALID_INPUT' })
  })
  it('المخرجات تُنقّى: حقل زائد من المنصة لا يصل للنموذج', async () => {
    let n = 0
    const { f, seen } = fakeFetch(() =>
      n++ === 0 ? { json: { choices: [{ message: { content: null, tool_calls: [{ id: 'c1', function: { name: 'get_student_subscription', arguments: '{}' } }] } }] } } : { json: { choices: [{ message: { content: 'اشتراكك مفعّل' } }] } }
    )
    const d = deps(settings({ primary: 'ollama-qwen', fallback: null }), f, [], { get_student_subscription: { status: 'ACTIVE', plan: 'سنوي', startsAt: null, endsAt: null, passwordHash: 'SECRET', phone: '0550808122' } })
    await respond(input('general'), d)
    const toolMsg = seen[1]!.body.messages.find((m: any) => m.role === 'tool').content
    expect(toolMsg).not.toContain('SECRET')
    expect(toolMsg).not.toContain('0550808122')
  })
})

describe('قسم «محركات الذكاء الاصطناعي» (اللوحة والآيفون)', () => {
  const admin = { id: 'u-admin', role: 'admin' as const }
  it('الموظف لا يغيّر شيئًا', () => {
    expect(() => applyEngineSettings(settings(), { primary: 'ollama-qwen' }, { id: 's', role: 'staff' })).toThrow(AdminError)
  })
  it('تبديل فوري للمحرك الرئيسي مع سجل تدقيق', () => {
    const r = applyEngineSettings(settings(), { primary: 'ollama-qwen', fallback: 'claude-mcp' }, admin, now)
    expect(r.settings.primary).toBe('ollama-qwen')
    expect(r.audit.map((a) => a.action)).toEqual(['ai.engines.primary', 'ai.engines.fallback'])
  })
  it('اعتماد محرك مدفوع يحتاج Face ID/كلمة السر حديثًا', () => {
    expect(() => applyEngineSettings(DEFAULT_ENGINE_SETTINGS, { approvePaid: ['openai'] }, admin, now)).toThrow(/تأكيد الهوية/)
    const r = applyEngineSettings(DEFAULT_ENGINE_SETTINGS, { approvePaid: ['openai'] }, { ...admin, reauthAt: new Date(now.getTime() - 60_000) }, now)
    expect(r.settings.providers.find((p) => p.id === 'openai')!.paidApprovedAt).toBe(now.toISOString())
  })
  it('لا يمكن تحويل محرك API إلى «مجاني» للالتفاف على الموافقة', () => {
    const s = structuredClone(DEFAULT_ENGINE_SETTINGS)
    s.providers.find((p) => p.id === 'openai')!.paid = false
    expect(engineSettingsSchema.safeParse(s).success).toBe(false)
  })
  it('زر إيقاف كل المدفوع', () => {
    expect(stopAllPaid(settings({ paidEnabled: true }), admin, now).settings.paidEnabled).toBe(false)
  })
  it('العرض لا يكشف أي مفتاح، ويعرض الحالة والاستهلاك', () => {
    const v = enginesView(DEFAULT_ENGINE_SETTINGS, { settings: DEFAULT_ENGINE_SETTINGS, ledger: new MemoryLedger(() => now), keyFor: () => 'sk-SECRET', breakers: new Map(), now: () => now })
    expect(JSON.stringify(v)).not.toContain('sk-SECRET')
    expect(v.providers.find((p) => p.id === 'openai')!.status).toBe('غير متاح: مطفأ')
    expect(v.providers.find((p) => p.id === 'claude-mcp')!.status).toBe('جاهز')
    expect(v.intentRoutes).toHaveLength(6)
  })
  it('اختبار الاتصال: المدفوع غير المعتمد لا يُرسل أي طلب، والمحلي يُختبر فعليًا', async () => {
    const { f, seen } = fakeFetch(() => ({ json: { choices: [{ message: { content: 'ok' } }] } }))
    const paid = await testConnection(DEFAULT_ENGINE_SETTINGS, 'openai', { keyFor: () => 'k', fetchImpl: f }, admin)
    expect(paid).toMatchObject({ ok: false, billed: false })
    expect(seen).toHaveLength(0)
    const local = await testConnection(DEFAULT_ENGINE_SETTINGS, 'ollama-qwen', { keyFor: () => undefined, fetchImpl: f }, admin)
    expect(local.ok).toBe(true)
    const mcp = await testConnection(DEFAULT_ENGINE_SETTINGS, 'claude-mcp', { keyFor: () => undefined, claudeMcpLastSeenAt: new Date(now.getTime() - 60_000), now: () => now }, admin)
    expect(mcp.ok).toBe(true)
  })
})
