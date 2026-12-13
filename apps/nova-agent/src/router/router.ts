/**
 * الموجّه الهجين: أرخص طبقة تكفي، مع سقف تكلفة وقاطع دائرة لكل مزوّد.
 * المزوّدون يُضبطون من لوحة التحكم (لا من الشيفرة): أي واجهة OpenAI-متوافقة (Ollama/Qwen/Llama/vLLM)
 * أو Anthropic Messages API.
 */
import type { IntentSignals } from '../policy/intent.js'

export type Tier = 'kb' | 'tools' | 'light' | 'strong' | 'human' | 'approval'

export interface ProviderConfig {
  id: string
  kind: 'anthropic' | 'openai_compatible'
  model: string
  baseUrl?: string
  /** دولار لكل مليون رمز (للتقدير) */
  inputUsdPerMTok: number
  outputUsdPerMTok: number
}

export interface RouterSettings {
  light: ProviderConfig | null
  strong: ProviderConfig | null
  kbMinConfidence: number
  dailyBudgetUsd: number
}

export interface RouteInput {
  signals: IntentSignals
  kbConfidence: number
  /** سؤال عن بيانات شخصية/طلب/سعر حي */
  needsLiveData: boolean
  /** تعدد خطوات أو تشخيص */
  complex: boolean
  spentTodayUsd: number
}

export interface RouteDecision {
  tier: Tier
  provider: ProviderConfig | null
  why: string
}

export class CircuitBreaker {
  private failures = 0
  private openedAt = 0
  constructor(
    private readonly threshold = 3,
    private readonly coolDownMs = 60_000
  ) {}
  available(now = Date.now()): boolean {
    if (this.failures < this.threshold) return true
    if (now - this.openedAt >= this.coolDownMs) {
      this.failures = this.threshold - 1 // نصف مفتوح: محاولة واحدة
      return true
    }
    return false
  }
  success() {
    this.failures = 0
  }
  failure(now = Date.now()) {
    this.failures++
    if (this.failures >= this.threshold) this.openedAt = now
  }
}

export function route(i: RouteInput, s: RouterSettings, health: (p: ProviderConfig) => boolean): RouteDecision {
  if (i.signals.sensitive) return { tier: 'approval', provider: null, why: `طلب حساس: ${i.signals.sensitive}` }
  if (i.signals.injection) return { tier: 'human', provider: null, why: 'محاولة تجاوز التعليمات' }
  if (i.signals.angry) return { tier: 'human', provider: null, why: 'غضب/تهديد — موظف أفضل' }
  if (!i.needsLiveData && i.kbConfidence >= s.kbMinConfidence) return { tier: 'kb', provider: null, why: 'إجابة معتمدة من قاعدة المعرفة' }

  const overBudget = i.spentTodayUsd >= s.dailyBudgetUsd
  const usable = (p: ProviderConfig | null) => (p && health(p) ? p : null)
  const light = usable(s.light)
  const strong = overBudget ? null : usable(s.strong)

  if (i.complex) {
    if (strong) return { tier: 'strong', provider: strong, why: 'حالة معقدة' }
    if (light) return { tier: 'light', provider: light, why: overBudget ? 'السقف اليومي بلغ — نموذج خفيف' : 'النموذج القوي متعطل — خفيف' }
    return { tier: 'human', provider: null, why: 'لا مزوّد متاح' }
  }
  if (i.needsLiveData && light) return { tier: 'tools', provider: light, why: 'بيانات حية عبر الأدوات' }
  if (light) return { tier: 'light', provider: light, why: 'محادثة عادية' }
  if (strong) return { tier: i.needsLiveData ? 'tools' : 'strong', provider: strong, why: 'لا نموذج خفيف — القوي' }
  return { tier: 'human', provider: null, why: overBudget ? 'السقف اليومي بلغ' : 'لا مزوّد متاح' }
}

export function estimateCostUsd(p: ProviderConfig, inputTokens: number, outputTokens: number): number {
  return (inputTokens * p.inputUsdPerMTok + outputTokens * p.outputUsdPerMTok) / 1_000_000
}
