/**
 * الطبقة 0–1 قبل أي محرك: هل نحتاج نموذجًا أصلًا؟ ولأي نوع استفسار؟
 * اختيار المحرك نفسه (Claude MCP / محلي / API) في src/ai/engine.ts حسب إعدادات اللوحة.
 */
import type { IntentClass } from '../ai/settings.js'
import type { IntentSignals } from '../policy/intent.js'

export type Tier = 'kb' | 'approval' | 'human' | 'model'

export interface TierInput {
  signals: IntentSignals
  kbConfidence: number
  kbMinConfidence: number
  intent: IntentClass
}

export interface TierDecision {
  tier: Tier
  intent: IntentClass
  why: string
}

export function decideTier(i: TierInput): TierDecision {
  if (i.signals.sensitive) return { tier: 'approval', intent: i.intent, why: `طلب حساس: ${i.signals.sensitive}` }
  if (i.signals.injection) return { tier: 'human', intent: i.intent, why: 'محاولة تجاوز التعليمات' }
  if (i.signals.angry) return { tier: 'human', intent: i.intent, why: 'غضب/تهديد — موظف أفضل' }
  // الأسعار وبيانات التلميذ والطلبات تأتي دائمًا من المصدر الحي عبر الأدوات، حتى لو طابقت FAQ
  const live = i.intent === 'student_data' || i.intent === 'sales'
  if (!live && i.kbConfidence >= i.kbMinConfidence) return { tier: 'kb', intent: i.intent, why: 'إجابة معتمدة من قاعدة المعرفة' }
  return { tier: 'model', intent: i.intent, why: live ? 'بيانات حية عبر أدوات MCP' : 'يحتاج محركًا' }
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
