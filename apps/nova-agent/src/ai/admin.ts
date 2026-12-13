/**
 * خدمة قسم «محركات الذكاء الاصطناعي» — نفس الدوال تخدم لوحة Next.js وتطبيق SwiftUI (عبر admin API).
 * المدير وحده يغيّر. تفعيل محرك مدفوع يحتاج موافقة صريحة (approvePaid) تُسجَّل باسمه ووقته،
 * ولا يمكن أن يحدث تلقائيًا أو من MCP أو من النموذج.
 */
import { createProvider } from './adapters.js'
import { breakerFor, skipReason, type EngineDeps, type Ledger, type SkipReason } from './engine.js'
import { engineSettingsSchema, INTENT_CLASSES, INTENT_LABEL_AR, type EngineSettings, type IntentClass } from './settings.js'
import type { FetchLike } from './types.js'
import { ProviderError } from './types.js'

export interface AdminActor {
  id: string
  role: 'admin' | 'staff'
  /** تأكيد حديث (Face ID في الآيفون / كلمة السر في اللوحة) — إلزامي لاعتماد محرك مدفوع */
  reauthAt?: Date
}

export class AdminError extends Error {
  constructor(
    readonly code: 'FORBIDDEN' | 'INVALID' | 'REAUTH_REQUIRED' | 'NOT_FOUND',
    message: string
  ) {
    super(message)
  }
}

export interface EngineAuditEntry {
  actorId: string
  action: string
  details: Record<string, unknown>
  at: Date
}

function requireAdmin(a: AdminActor) {
  if (a.role !== 'admin') throw new AdminError('FORBIDDEN', 'المدير وحده يغيّر إعدادات المحركات')
}

const REAUTH_WINDOW_MS = 5 * 60_000

/** ما تعرضه الشاشة: بلا أي مفتاح، مع الحالة والاستهلاك */
export function enginesView(s: EngineSettings, deps: Pick<EngineDeps, 'ledger' | 'keyFor' | 'breakers' | 'settings' | 'now'> & Partial<EngineDeps>, extra: { claudeMcpLastSeenAt?: Date | null } = {}) {
  const now = deps.now?.() ?? new Date()
  const full = { ...deps, settings: s } as EngineDeps
  return {
    primary: s.primary,
    fallback: s.fallback,
    failoverAllowed: s.failoverAllowed,
    paidEnabled: s.paidEnabled,
    caps: { dailyUsd: s.dailyCapUsd, monthlyUsd: s.monthlyCapUsd, spentTodayUsd: round(deps.ledger.spentUsd('day')), spentMonthUsd: round(deps.ledger.spentUsd('month')) },
    claudeMcpTimeoutMinutes: s.claudeMcpTimeoutMinutes,
    intentRoutes: INTENT_CLASSES.map((i) => ({ intent: i, label: INTENT_LABEL_AR[i], providerId: s.intentRoutes[i] ?? null })),
    providers: s.providers.map((p) => {
      const skip: SkipReason | null = skipReason(p, full)
      return {
        id: p.id,
        kind: p.kind,
        label: p.label,
        model: p.model,
        enabled: p.enabled,
        paid: p.paid,
        paidApproved: Boolean(p.paidApprovedAt),
        hasKey: p.kind === 'claude_mcp' || p.kind === 'ollama' ? null : Boolean(deps.keyFor(p.id)),
        status: skip ? `غير متاح: ${SKIP_AR[skip]}` : 'جاهز',
        circuitOpen: p.kind !== 'claude_mcp' && !breakerFor(full, p.id).available(now.getTime()),
        spentTodayUsd: round(deps.ledger.spentUsd('day', p.id)),
        spentMonthUsd: round(deps.ledger.spentUsd('month', p.id)),
        ...(p.kind === 'claude_mcp' ? { supervisorOnline: Boolean(extra.claudeMcpLastSeenAt && now.getTime() - extra.claudeMcpLastSeenAt.getTime() < 15 * 60_000) } : {})
      }
    })
  }
}

export const SKIP_AR: Record<SkipReason, string> = {
  disabled: 'مطفأ',
  paid_off: 'المحركات المدفوعة موقوفة',
  paid_not_approved: 'بانتظار موافقتك',
  provider_cap: 'بلغ سقفه الخاص',
  daily_cap: 'بلغ السقف اليومي',
  monthly_cap: 'بلغ السقف الشهري',
  circuit_open: 'متعطل مؤقتًا (إعادة محاولة تلقائية)',
  no_key: 'لا مفتاح',
  claude_mcp_timeout: 'لم يُعالَج في المهلة',
  failover_not_allowed: 'التحويل غير مسموح',
  error: 'خطأ'
}

const round = (n: number) => Math.round(n * 10_000) / 10_000

export type SettingsPatch = Partial<Omit<EngineSettings, 'providers'>> & {
  providers?: { id: string; enabled?: boolean; model?: string; baseUrl?: string; inputUsdPerMTok?: number; outputUsdPerMTok?: number; dailyCapUsd?: number | null }[]
  /** اعتماد محركات مدفوعة بالاسم — يحتاج reauth حديثًا */
  approvePaid?: string[]
  /** سحب الاعتماد */
  revokePaid?: string[]
}

/**
 * يطبّق تعديلًا ويعيد الإعدادات الجديدة (يحفظها المستدعي في القاعدة) مع سجل تدقيق.
 * التبديل الفوري بين المحركات = patch { primary } — يسري على الرسالة التالية مباشرة.
 */
export function applyEngineSettings(current: EngineSettings, patch: SettingsPatch, actor: AdminActor, now = new Date()): { settings: EngineSettings; audit: EngineAuditEntry[] } {
  requireAdmin(actor)
  const audit: EngineAuditEntry[] = []
  const next: EngineSettings = structuredClone(current)

  for (const k of ['primary', 'fallback', 'failoverAllowed', 'intentRoutes', 'paidEnabled', 'dailyCapUsd', 'monthlyCapUsd', 'claudeMcpTimeoutMinutes'] as const) {
    if (patch[k] !== undefined) {
      ;(next as Record<string, unknown>)[k] = patch[k]
      audit.push({ actorId: actor.id, action: `ai.engines.${k}`, details: { from: current[k], to: patch[k] }, at: now })
    }
  }
  for (const u of patch.providers ?? []) {
    const p = next.providers.find((x) => x.id === u.id)
    if (!p) throw new AdminError('NOT_FOUND', `محرك غير معروف: ${u.id}`)
    const { id: _id, ...fields } = u
    Object.assign(p, fields)
    audit.push({ actorId: actor.id, action: 'ai.engines.provider', details: { id: u.id, ...fields }, at: now })
  }
  const approve = patch.approvePaid ?? []
  if (approve.length) {
    if (!actor.reauthAt || now.getTime() - actor.reauthAt.getTime() > REAUTH_WINDOW_MS) throw new AdminError('REAUTH_REQUIRED', 'اعتماد محرك مدفوع يحتاج تأكيد الهوية (Face ID / كلمة السر)')
    for (const id of approve) {
      const p = next.providers.find((x) => x.id === id)
      if (!p) throw new AdminError('NOT_FOUND', `محرك غير معروف: ${id}`)
      if (!p.paid) continue
      p.paidApprovedAt = now.toISOString()
      audit.push({ actorId: actor.id, action: 'ai.engines.approve_paid', details: { id }, at: now })
    }
  }
  for (const id of patch.revokePaid ?? []) {
    const p = next.providers.find((x) => x.id === id)
    if (p) {
      p.paidApprovedAt = null
      audit.push({ actorId: actor.id, action: 'ai.engines.revoke_paid', details: { id }, at: now })
    }
  }

  const parsed = engineSettingsSchema.safeParse(next)
  if (!parsed.success) throw new AdminError('INVALID', parsed.error.issues.map((i) => i.message).join('؛ '))
  return { settings: parsed.data, audit }
}

/** زر «إيقاف المحركات المدفوعة بالكامل» */
export function stopAllPaid(current: EngineSettings, actor: AdminActor, now = new Date()) {
  return applyEngineSettings(current, { paidEnabled: false }, actor, now)
}

export interface ConnectionTest {
  providerId: string
  ok: boolean
  latencyMs: number | null
  message: string
  /** هل كلّف الاختبار شيئًا؟ */
  billed: boolean
}

/**
 * «اختبار الاتصال». المحركات المدفوعة: لا تُختبر إلا إن كانت معتمدة (الاختبار نفسه يستهلك بضعة رموز).
 * Claude عبر MCP: نتحقق من آخر اتصال للموصل (لا نداء).
 */
export async function testConnection(s: EngineSettings, providerId: string, deps: { keyFor: (id: string) => string | undefined; fetchImpl?: FetchLike; ledger?: Ledger; claudeMcpLastSeenAt?: Date | null; now?: () => Date }, actor: AdminActor): Promise<ConnectionTest> {
  requireAdmin(actor)
  const p = s.providers.find((x) => x.id === providerId)
  if (!p) throw new AdminError('NOT_FOUND', `محرك غير معروف: ${providerId}`)
  const now = deps.now?.() ?? new Date()
  if (p.kind === 'claude_mcp') {
    const seen = deps.claudeMcpLastSeenAt
    const online = Boolean(seen && now.getTime() - seen.getTime() < 15 * 60_000)
    return { providerId, ok: online, latencyMs: null, billed: false, message: online ? 'الموصل متصل: Claude استعمل أدوات MCP مؤخرًا' : 'لم يتصل Claude بالموصل في آخر 15 دقيقة — افتح Claude وتأكد من تفعيل موصل Nova Agent' }
  }
  if (p.paid && !p.paidApprovedAt) return { providerId, ok: false, latencyMs: null, billed: false, message: 'محرك مدفوع غير معتمد — لم يُرسل أي طلب' }
  const provider = createProvider({ ...p, apiKey: deps.keyFor(p.id) }, deps.fetchImpl)
  if (!provider) return { providerId, ok: false, latencyMs: null, billed: false, message: 'نوع غير مدعوم' }
  const t0 = Date.now()
  try {
    const r = await provider.chat({ system: 'Reply with: ok', turns: [{ role: 'user', text: 'ping' }], tools: [], maxTokens: 5, timeoutMs: 15_000 })
    const cost = (r.usage.inputTokens * p.inputUsdPerMTok + r.usage.outputTokens * p.outputUsdPerMTok) / 1_000_000
    if (p.paid) deps.ledger?.record(p.id, r.usage.inputTokens, r.usage.outputTokens, cost)
    return { providerId, ok: true, latencyMs: Date.now() - t0, billed: p.paid, message: `يعمل (${p.model})` }
  } catch (e) {
    const kind = e instanceof ProviderError ? e.kind : 'unavailable'
    const msg: Record<string, string> = { auth: 'المفتاح مرفوض', rate_limit: 'تجاوز حد الطلبات مؤقتًا', quota: 'نفد الرصيد أو الحصة', timeout: 'لا ردّ (مهلة)', unavailable: 'لا يمكن الوصول إلى المحرك', bad_response: 'ردّ غير مفهوم', config: 'إعداد ناقص (المفتاح أو النموذج)' }
    return { providerId, ok: false, latencyMs: Date.now() - t0, billed: false, message: msg[kind] ?? 'خطأ' }
  }
}

export type { IntentClass }
