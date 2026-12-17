/**
 * العامل: يلتقط مهام «reply» من الطابور (FOR UPDATE SKIP LOCKED) ويقرّر لكل رسالة:
 *   حراس ← إشارات (حساس/حقن/غضب) ← طبقة (معرفة/موافقة/موظف/محرك) ← سلسلة المحركات.
 * - محرك Claude عبر MCP ⇒ تُعلَّم المحادثة awaiting_claude_since، وتُجدول إعادة فحص بعد المهلة:
 *   إن لم يرد Claude (أو موظف) خلالها يكمل المحرك التالي (المحلي) تلقائيًا.
 * - الرد يُكتب في messages + outbox، ويرسله meta/sender.ts إلى Graph API.
 * - وضع المسودة (الافتراضي): النموذج المحلي يكتب فورًا، لكنه لا يُرسل إلا التحية الثابتة
 *   وأجوبة الأسعار المطابقة للمنصة؛ الباقي مسودة يراجعها Claude، وإن لم يراجعها في المهلة تُحوَّل للمدير.
 * - خطأ ⇒ إعادة محاولة بتأخير متزايد، ثم dead (يظهر في اللوحة) — الرسالة لا تضيع.
 */
import { respond, type EngineDeps } from './ai/engine.js'
import { DEFAULT_ENGINE_SETTINGS, engineSettingsSchema, type EngineSettings, type IntentClass } from './ai/settings.js'
import type { Turn } from './ai/types.js'
import type { Db } from './db/index.js'
import { escalate } from './mcp/backend.js'
import type { CallContext } from './policy/authorize.js'
import { detectSignals } from './policy/intent.js'
import type { PlatformClient } from './platform/client.js'
import { DEFAULT_GUARDS, guard } from './queue/guards.js'
import { decideTier } from './router/router.js'
import { searchChunks, searchFaq } from './kb/index.js'
import type { DbLedger } from './ai/ledger.js'
import { isPriceQuestion, priceReply, streamOf } from './ai/prices.js'
import { DEFAULT_LOCAL_MODE, GREETING_REPLY, isPureGreeting, judgeLocalReply, type LocalMode } from './ai/grounding.js'

/** تصنيف أولي بالكلمات (يكفي لاختيار المحرك؛ الفهم الحقيقي للمحرك نفسه) */
/** أسئلة محتوى الدروس — بالكلمة كاملة (بعد نزع ال/و/ف/ب/ل)، حتى لا تُطابق «مدرسة» أو «منصة» */
const PEDAGOGY_STEMS = ['مراجع', 'نعرب', 'اعرب', 'أعرب', 'يعرب', 'نراجع', 'بلاغ', 'اعراب', 'إعراب', 'تشبيه', 'استعار', 'كناي', 'مجاز', 'جناس', 'طباق', 'مقابل', 'سجع', 'محسن', 'بياني', 'اسلوب', 'أسلوب', 'نعت', 'تمييز', 'مفعول', 'فاعل', 'مبتدأ', 'مبتدا', 'عروض', 'قافي', 'قصيد', 'شاعر', 'تقويم', 'فكري', 'لغوي', 'تعبير', 'مقال', 'اشرح', 'اشرحلي', 'شرحلي', 'تحليل', 'تمرين', 'révision', 'exercice', 'explique']
export function isPedagogy(t: string): boolean {
  return t.split(/[\s،,.?؟!]+/).some((w) => {
    const bare = w.replace(/^(وال|فال|بال|لل|ال|و|ف|ب|ل)(?=..)/, '')
    return PEDAGOGY_STEMS.some((p) => w.startsWith(p) || bare.startsWith(p))
  })
}

/** سؤال عن شكل الحصص (مباشرة/مسجّلة/عددها) — جوابه ثابت في قاعدة المعرفة، لا يحتاج أدوات حية (17 ديسمبر) */
const SESSION_FORMAT_RE = /(مباشر|مسجل|لايف|ليف|\blive\b|حصه|حصص|direct|enregistr|s[ée]ances?)/
const OWN_DATA_RE = /(تاعي|ديالي|حسابي|دورتي|طلبي|طلبيتي|اشتراكي|mon |ma |mes )/
export function isSessionFormatQuestion(text: string): boolean {
  const t = text.toLowerCase().replace(/[ً-ْـ]/g, '').replace(/ة/g, 'ه')
  return SESSION_FORMAT_RE.test(t) && !OWN_DATA_RE.test(t) && !isPriceQuestion(text)
}

export function classifyIntent(text: string): IntentClass {
  const base = classifyIntentRaw(text)
  // «الدورة مباشرة ولا مسجّلة؟» ليست طلب سعر ولا بيانات تلميذ: تمر إلى الجواب المعتمد
  return (base === 'sales' || base === 'student_data') && isSessionFormatQuestion(text) ? 'general' : base
}

function classifyIntentRaw(text: string): IntentClass {
  const t = text.toLowerCase()
  if (/(سعر|سوم|شحال|بكم|prix|combien|عرض|offre|كيفاش نطلب|commander|الدورة|cours|اشتراك سنوي)/.test(t) && !/(تاعي|ديالي|mon |ma )/.test(t)) return 'sales'
  if (/(اشتراك|طلبي|طلبية|الطلبية|commande|abonnement|الكتب ماوصلو|ليفرور|livraison|حسابي|دورتي)/.test(t)) return 'student_data'
  if (/(فيديو|vidéo|video|الكود|code|كلمة السر|mot de passe|connect|نسيت|شاشة|ما يخدمش|مايخدمش|bug|تطبيق)/.test(t)) return 'tech_support'
  if (isPedagogy(t)) return 'pedagogy'
  return 'general'
}

export interface WorkerDeps {
  db: Db
  platform: PlatformClient
  engine: Omit<EngineDeps, 'settings'>
  workerId?: string
  now?: () => Date
}

export async function loadEngineSettings(db: Db): Promise<EngineSettings> {
  const r = await db.query<{ value: unknown }>(`SELECT value FROM settings WHERE key='ai.engines'`)
  const parsed = engineSettingsSchema.safeParse(r.rows[0]?.value)
  return parsed.success ? parsed.data : DEFAULT_ENGINE_SETTINGS
}

export async function settingNumber(db: Db, key: string, dflt: number): Promise<number> {
  const v = (await db.query<{ value: unknown }>(`SELECT value FROM settings WHERE key=$1`, [key])).rows[0]?.value
  return typeof v === 'number' && Number.isFinite(v) ? v : dflt
}

/**
 * وضع الرد (قرار المالك 17 ديسمبر 2026): «claude_only» هو الافتراضي — لا رد آلي إطلاقًا (لا قاعدة معرفة قديمة،
 * ولا قوالب، ولا أسعار آلية، ولا نموذج محلي)، وكل رسالة تنتظر Claude عبر MCP في get_review_batch.
 * «auto» يعيد السلوك القديم، ولا يُفعَّل إلا بإعداد صريح reply.mode="auto".
 */
export async function replyMode(db: Db): Promise<'claude_only' | 'auto'> {
  const v = (await db.query<{ value: unknown }>(`SELECT value FROM settings WHERE key='reply.mode'`)).rows[0]?.value
  return v === 'auto' ? 'auto' : 'claude_only'
}

async function killSwitch(db: Db) {
  const r = await db.query<{ value: unknown }>(`SELECT value FROM settings WHERE key='kill_switch'`)
  return r.rows[0]?.value === true
}

async function botReply(db: Db, conversationId: string, replyTo: string, text: string, meta: { provider?: string; tier: string; costUsd?: number }) {
  const key = `bot:${replyTo}`
  const ins = await db.query(`INSERT INTO messages (conversation_id, direction, author, idempotency_key, text, provider, tier, cost_usd) VALUES ($1,'out','bot',$2,$3,$4,$5,$6) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`, [conversationId, key, text, meta.provider ?? null, meta.tier, meta.costUsd ?? 0])
  if (!ins.rows.length) return false // رددنا عليها من قبل: لا رد مكرر
  await db.query(`INSERT INTO outbox (idempotency_key, conversation_id, kind, payload) VALUES ($1,$2,'message',$3) ON CONFLICT (idempotency_key) DO NOTHING`, [key, conversationId, JSON.stringify({ text })])
  await db.query(`UPDATE conversations SET last_bot_reply_at=now(), awaiting_claude_since=NULL, draft_text=NULL, draft_provider=NULL, draft_at=NULL, updated_at=now() WHERE id=$1`, [conversationId])
  return true
}

export async function loadLocalMode(db: Db): Promise<LocalMode> {
  const v = (await db.query<{ value: unknown }>(`SELECT value FROM settings WHERE key='ai.localMode'`)).rows[0]?.value
  return v === 'auto' || v === 'draft' ? v : DEFAULT_LOCAL_MODE
}

async function saveDraft(db: Db, conversationId: string, text: string, provider: string, now: Date) {
  await db.query(`UPDATE conversations SET draft_text=$2, draft_provider=$3, draft_at=$4, awaiting_claude_since=coalesce(awaiting_claude_since, $4), updated_at=now() WHERE id=$1`, [conversationId, text.slice(0, 4000), provider, now])
}

export const PEDAGOGY_REPLY =
  'سؤال جميل 🌷 شرح الدروس وتفاصيلها يقدّمه الأستاذ حيقون أسامة بنفسه في دورته على منصة مدرسة، والمساعد هنا للتسجيل والدفع والمساعدة التقنية فقط.\nإن كنت مشتركًا فاطرح سؤالك في القسم الافتراضي لدورتك، وإن لم تكن مشتركًا اكتب «الأسعار» لتعرف عروض الدورة.'

export type ReplyOutcome = 'replied' | 'kb' | 'template' | 'draft' | 'approval' | 'human' | 'deferred_to_claude' | `skipped:${string}`

export async function processReply(payload: { conversationId: string; idempotencyKey: string }, deps: WorkerDeps): Promise<ReplyOutcome> {
  const { db } = deps
  const now = deps.now?.() ?? new Date()
  const conv = (await db.query<any>(`SELECT * FROM conversations WHERE id=$1`, [payload.conversationId])).rows[0]
  if (!conv) return 'skipped:no_conversation'
  const msg = (await db.query<{ text: string | null; attachments: unknown[]; created_at: Date }>(`SELECT text, attachments, created_at FROM messages WHERE idempotency_key=$1`, [payload.idempotencyKey])).rows[0]
  if (!msg) return 'skipped:no_message'

  // أجاب عنها Claude أو الموظف بعد وصولها (مثلًا في إعادة الفحص) ⇒ لا رد ثانٍ
  if ((await db.query(`SELECT 1 FROM messages WHERE conversation_id=$1 AND author='staff' AND created_at > $2`, [conv.id, msg.created_at])).rows.length) return 'skipped:ANSWERED'

  // حالة الحراس من القاعدة
  const answered = (await db.query(`SELECT 1 FROM messages WHERE idempotency_key=$1`, [`bot:${payload.idempotencyKey}`])).rows.length > 0
  const recent = (await db.query<{ author: string; text: string | null; created_at: Date }>(`SELECT author, text, created_at FROM messages WHERE conversation_id=$1 AND created_at > $2::timestamptz - interval '10 minutes' AND idempotency_key <> $3 ORDER BY created_at`, [conv.id, now, payload.idempotencyKey])).rows
  const runGuard = (kill: boolean) => guard(
    { idempotencyKey: payload.idempotencyKey, text: msg.text, hasAttachments: Array.isArray(msg.attachments) && msg.attachments.length > 0, now },
    {
      recentUserTexts: recent.filter((r) => r.author === 'user' && r.text).map((r) => ({ text: r.text!, at: new Date(r.created_at) })),
      recentBotReplies: recent.filter((r) => r.author === 'bot').map((r) => ({ at: new Date(r.created_at) })),
      humanTookOverAt: conv.human_took_over_at ? new Date(conv.human_took_over_at) : null,
      autoReplyPaused: conv.auto_reply_paused,
      lastUserMessageAt: new Date(msg.created_at),
      processedKeys: new Set(answered ? [payload.idempotencyKey] : [])
    },
    { ...DEFAULT_GUARDS, killSwitch: kill }
  )

  // Claude وحده: لا يُرسل شيء آليًا. الإيقاف العام (kill_switch) لا يُسقط الرسالة هنا، لأنه لا يوجد ما يُوقف،
  // ولو أسقطها لما وصلت إلى Claude. ورسالة تصل والمدير يرد بنفسه تُعرض على Claude أيضًا (يرى رد المدير في السجل).
  if ((await replyMode(db)) === 'claude_only') {
    const cg = runGuard(false)
    if (cg.action === 'skip' && cg.reason !== 'HUMAN_ACTIVE') return `skipped:${cg.reason}`
    if (cg.action === 'to_human') {
      await escalate(db, conv.id, cg.reason)
      return 'human'
    }
    await db.query(`UPDATE conversations SET awaiting_claude_since=coalesce(awaiting_claude_since, $2), updated_at=now() WHERE id=$1`, [conv.id, now])
    return 'deferred_to_claude'
  }

  const g = runGuard(await killSwitch(db))
  if (g.action === 'skip') return `skipped:${g.reason}`
  if (g.action === 'to_human') {
    await escalate(db, conv.id, g.reason)
    return 'human'
  }
  if (!msg.text?.trim()) {
    // صوت/صورة دون نص: التفريغ الصوتي في المرحلة 3؛ حتى ذلك الحين لموظف
    await escalate(db, conv.id, 'مرفق دون نص')
    return 'human'
  }

  if (isPureGreeting(msg.text)) {
    await botReply(db, conv.id, payload.idempotencyKey, GREETING_REPLY, { tier: 'template', provider: 'template' })
    return 'template'
  }

  const signals = detectSignals(msg.text)
  const intent = classifyIntent(msg.text)
  const history = (await db.query<{ author: string; text: string | null }>(`SELECT author, text FROM (SELECT * FROM messages WHERE conversation_id=$1 AND created_at <= $2 ORDER BY created_at DESC LIMIT 12) x ORDER BY created_at`, [conv.id, msg.created_at])).rows

  // سؤال السعر (أو ذكر الشعبة بعد سؤال سعر لم يُجب): قالب من الكتالوج الحي، دون نموذج — قبل قاعدة المعرفة
  // (طلب موافقة أو تلاعب لا يمرّ من هنا)
  const recentUser = history.filter((h) => h.author === 'user' && h.text).slice(-4).map((h) => h.text!)
  const lastBot = [...history].reverse().find((h) => h.author !== 'user')
  const askedPriceBefore = recentUser.slice(0, -1).some(isPriceQuestion) && !(lastBot?.text ?? '').includes('«الكتب والدورات»')
  const group = streamOf(msg.text) ?? streamOf(recentUser.join(' '))
  if (!signals.sensitive && !signals.injection && (isPriceQuestion(msg.text) || (askedPriceBefore && streamOf(msg.text)))) {
    const text = await priceReply(deps.engine.backend, { caller: 'agent_auto', conversationId: conv.id, grant: null, now }, group).catch(() => null)
    if (text) {
      await botReply(db, conv.id, payload.idempotencyKey, text, { tier: 'template', provider: 'catalog' })
      return 'template'
    }
  }

  const kbHit = await searchFaq(db, msg.text)
  const kbMin = await settingNumber(db, 'kb.minConfidence', 0.82)
  const tier = decideTier({ signals, kbConfidence: kbHit?.score ?? 0, kbMinConfidence: kbMin, intent })
  if (tier.tier === 'kb' && kbHit) {
    await botReply(db, conv.id, payload.idempotencyKey, kbHit.answer, { tier: 'kb', provider: 'kb' })
    return 'kb'
  }
  if (tier.tier === 'approval') {
    await db.query(`INSERT INTO approvals (conversation_id, action, reason, details, requested_by) VALUES ($1,$2,$3,'{}','agent_auto')`, [conv.id, signals.sensitive, msg.text.slice(0, 500)])
    await escalate(db, conv.id, `طلب موافقة: ${signals.sensitive}`)
    await botReply(db, conv.id, payload.idempotencyKey, 'وصلنا طلبك، وسيراجعه فريق الإدارة ويرد عليك هنا في أقرب وقت 🙏', { tier: 'approval' })
    return 'approval'
  }
  if (tier.tier === 'human') {
    await escalate(db, conv.id, tier.why)
    return 'human'
  }

  // قرار المدير (14 ديسمبر): المساعد لا يشرح الدروس ولا يجيب عن محتواها — ردّ ثابت يوجّه إلى الدورة
  if (intent === 'pedagogy') {
    await botReply(db, conv.id, payload.idempotencyKey, PEDAGOGY_REPLY, { tier: 'template', provider: 'template' })
    return 'template'
  }

  // المحرك: سياق المحادثة (آخر 12 رسالة) بصيغة محايدة
  const turns: Turn[] = history.filter((h) => h.text).map((h) => (h.author === 'user' ? { role: 'user', text: h.text! } : { role: 'assistant', text: h.text! }))
  let grant: CallContext['grant'] = null
  try {
    const gs = await deps.platform.grantStatus(conv.id)
    if (gs.verified) grant = { grantId: 'platform', studentId: 'held-by-platform', conversationId: conv.id, expiresAt: gs.expiresAt ? new Date(gs.expiresAt) : new Date(now.getTime() + 60_000) }
  } catch {
    // المنصة غير متاحة: يكمل دون منحة (أدوات التلميذ ستُرفض وتُقترح إعادة المحاولة)
  }
  const settings = await loadEngineSettings(db)
  const localMode = await loadLocalMode(db)
  const isLocal = (id: string) => settings.providers.find((p) => p.id === id)?.kind === 'ollama'
  // وضع المسودة: انتهت مهلة مراجعة Claude دون رد ⇒ للمدير (لا إرسال آلي لمسودة غير مراجعة)
  if (localMode === 'draft' && conv.awaiting_claude_since && now.getTime() - new Date(conv.awaiting_claude_since).getTime() >= settings.claudeMcpTimeoutMinutes * 60_000) {
    await escalate(db, conv.id, conv.draft_text ? 'مسودة النموذج المحلي لم تُراجع في المهلة' : 'لم يرد Claude في المهلة')
    return 'human'
  }
  const ledger = deps.engine.ledger as Partial<DbLedger>
  if (typeof ledger.refresh === 'function') await ledger.refresh()
  const persona = (await db.query<{ value: unknown }>(`SELECT value FROM settings WHERE key='persona'`)).rows[0]?.value
  const reference = (await searchChunks(db, msg.text)).map((c) => `${c.title}: ${c.text}`)
  const baseInput = { turns, intent, ctx: { caller: 'agent_auto' as const, conversationId: conv.id, grant, now }, persona: typeof persona === 'string' ? persona : undefined, reference }
  const engineDeps = { ...deps.engine, settings, now: () => now }
  const out = await respond({ ...baseInput, claudeMcpPendingSince: conv.awaiting_claude_since ? new Date(conv.awaiting_claude_since) : null }, engineDeps)

  /** رد نموذج محلي: يُرسل إن كان له سند، وإلا يُحفظ مسودة لمراجعة Claude */
  const handleLocal = async (o: { text: string; providerId: string; turns: Turn[]; costUsd: number }): Promise<ReplyOutcome> => {
    const v = judgeLocalReply({ mode: localMode, intent, text: o.text, turns: o.turns })
    if (v.send) {
      await botReply(db, conv.id, payload.idempotencyKey, o.text, { provider: o.providerId, tier: 'model', costUsd: o.costUsd })
      return 'replied'
    }
    await saveDraft(db, conv.id, o.text, o.providerId, now)
    return 'draft'
  }

  if (out.type === 'deferred_to_claude_mcp') {
    // وضع المسودة: المحلي يكتب الآن (يتخطى انتظار Claude) — يُرسل الموثَّق فورًا، والباقي مسودة جاهزة للمراجعة
    if (localMode === 'draft' && !conv.draft_text) {
      const local = await respond({ ...baseInput, claudeMcpPendingSince: new Date(0) }, engineDeps).catch(() => null)
      if (local?.type === 'reply' && isLocal(local.providerId)) {
        const r = await handleLocal(local)
        if (r === 'replied') return r
      }
    }
    await db.query(`UPDATE conversations SET awaiting_claude_since=coalesce(awaiting_claude_since, $2), updated_at=now() WHERE id=$1`, [conv.id, now])
    // إعادة فحص بعد المهلة: إن بقيت دون رد ينتقل المحرك للتالي
    await db.query(`INSERT INTO jobs (type, payload, run_after) VALUES ('reply', $1, $2)`, [JSON.stringify(payload), new Date(now.getTime() + settings.claudeMcpTimeoutMinutes * 60_000 + 5_000)])
    return 'deferred_to_claude'
  }
  if (out.type === 'human') {
    await escalate(db, conv.id, out.reason)
    return 'human'
  }
  if (isLocal(out.providerId) && localMode === 'draft') {
    const r = await handleLocal(out)
    if (r === 'draft') await escalate(db, conv.id, 'مسودة النموذج المحلي تنتظر المراجعة')
    return r
  }
  await botReply(db, conv.id, payload.idempotencyKey, out.text, { provider: out.providerId, tier: 'model', costUsd: out.costUsd })
  return 'replied'
}

/** يلتقط مهمة واحدة وينفّذها؛ يعيد false إن كان الطابور فارغًا */
export async function runOnce(deps: WorkerDeps): Promise<boolean> {
  const { db } = deps
  const id = deps.workerId ?? 'w1'
  const job = (
    await db.query<{ id: number; type: string; payload: any; attempts: number; max_attempts: number }>(
      `UPDATE jobs SET status='running', locked_at=now(), locked_by=$1, attempts=attempts+1
       WHERE id = (SELECT id FROM jobs WHERE status='queued' AND run_after <= now() ORDER BY run_after, id FOR UPDATE SKIP LOCKED LIMIT 1)
       RETURNING id, type, payload, attempts, max_attempts`,
      [id]
    )
  ).rows[0]
  if (!job) return false
  try {
    if (job.type === 'reply') await processReply(typeof job.payload === 'string' ? JSON.parse(job.payload) : job.payload, deps)
    await db.query(`UPDATE jobs SET status='done', locked_at=NULL WHERE id=$1`, [job.id])
  } catch (e) {
    const dead = job.attempts >= job.max_attempts
    const backoffSec = Math.min(600, 2 ** job.attempts * 5)
    await db.query(`UPDATE jobs SET status=$2, locked_at=NULL, last_error=$3, run_after=now() + ($4 || ' seconds')::interval WHERE id=$1`, [job.id, dead ? 'dead' : 'queued', (e as Error).message.slice(0, 300), String(backoffSec)])
  }
  return true
}
