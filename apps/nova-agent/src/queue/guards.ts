/**
 * حراس ما قبل الرد (طبقة 0، دالة نقية): هل يحق للروبوت أن يرد على هذه الرسالة الآن؟
 * الحالة تُحفظ في قاعدة nova_agent (conversations)؛ هنا المنطق فقط كي يُختبر.
 */

export interface ConversationState {
  /** آخر رسائل المستخدم (الأحدث آخرًا) للكشف عن التكرار والحلقات */
  recentUserTexts: { text: string; at: Date }[]
  /** آخر ردود الروبوت */
  recentBotReplies: { at: Date }[]
  /** متى تدخّل موظف آخر مرة (echo من الصفحة أو رد من الصندوق الموحد) */
  humanTookOverAt: Date | null
  /** إيقاف يدوي للمحادثة */
  autoReplyPaused: boolean
  /** آخر رسالة من المستخدم (لنافذة المراسلة) */
  lastUserMessageAt: Date | null
  /** معرّفات الرسائل التي عولجت (idempotency) */
  processedKeys: ReadonlySet<string>
}

export interface GuardConfig {
  /** إيقاف عام من لوحة التحكم (زر «إيقاف الروبوت فورًا») */
  killSwitch: boolean
  /** مدة صمت الروبوت بعد تدخل موظف */
  humanPauseMinutes: number
  /** نافذة المراسلة القياسية عند Meta */
  messagingWindowHours: number
  /** أكثر من هذا العدد من ردود الروبوت في دقيقتين ⇒ حلقة */
  maxBotRepliesPer2Min: number
  /** أكثر من هذا العدد من رسائل المستخدم في دقيقة ⇒ إغراق */
  maxUserMsgsPerMinute: number
}

export const DEFAULT_GUARDS: GuardConfig = { killSwitch: false, humanPauseMinutes: 720, messagingWindowHours: 24, maxBotRepliesPer2Min: 4, maxUserMsgsPerMinute: 8 }

export type GuardDecision =
  | { action: 'reply' }
  | { action: 'skip'; reason: 'DUPLICATE' | 'KILL_SWITCH' | 'PAUSED' | 'HUMAN_ACTIVE' | 'OUTSIDE_WINDOW' | 'EMPTY' }
  | { action: 'to_human'; reason: 'BOT_LOOP' | 'FLOOD' | 'REPEATED_SAME_TEXT' }

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

export function guard(input: { idempotencyKey: string; text: string | null; hasAttachments: boolean; now: Date }, s: ConversationState, cfg: GuardConfig = DEFAULT_GUARDS): GuardDecision {
  const { now } = input
  if (s.processedKeys.has(input.idempotencyKey)) return { action: 'skip', reason: 'DUPLICATE' }
  if (cfg.killSwitch) return { action: 'skip', reason: 'KILL_SWITCH' }
  if (s.autoReplyPaused) return { action: 'skip', reason: 'PAUSED' }
  if (s.humanTookOverAt && now.getTime() - s.humanTookOverAt.getTime() < cfg.humanPauseMinutes * 60_000) return { action: 'skip', reason: 'HUMAN_ACTIVE' }
  if (!input.text?.trim() && !input.hasAttachments) return { action: 'skip', reason: 'EMPTY' }

  // الرسالة الحالية نفسها تفتح النافذة؛ نتحقق أن الرد سيخرج داخلها (رسالة متأخرة في الطابور مثلًا)
  const windowStart = s.lastUserMessageAt ?? now
  if (now.getTime() - windowStart.getTime() > cfg.messagingWindowHours * 3_600_000) return { action: 'skip', reason: 'OUTSIDE_WINDOW' }

  const botRecent = s.recentBotReplies.filter((r) => now.getTime() - r.at.getTime() <= 120_000).length
  if (botRecent >= cfg.maxBotRepliesPer2Min) return { action: 'to_human', reason: 'BOT_LOOP' }

  const userLastMinute = s.recentUserTexts.filter((r) => now.getTime() - r.at.getTime() <= 60_000).length
  if (userLastMinute >= cfg.maxUserMsgsPerMinute) return { action: 'to_human', reason: 'FLOOD' }

  if (input.text) {
    const t = norm(input.text)
    const same = s.recentUserTexts.filter((r) => norm(r.text) === t && now.getTime() - r.at.getTime() <= 600_000).length
    if (same >= 2) return { action: 'to_human', reason: 'REPEATED_SAME_TEXT' }
  }
  return { action: 'reply' }
}
