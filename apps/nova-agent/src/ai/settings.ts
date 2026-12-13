/**
 * إعدادات «محركات الذكاء الاصطناعي» كما تحفظها لوحة التحكم وتطبيق الآيفون (جدول settings، المفتاح ai.engines).
 * المفاتيح السرية لا تُخزَّن هنا: تُحفظ مشفّرة منفصلة (secrets) وتُحقن عند النداء فقط.
 */
import { z } from 'zod'

export const INTENT_CLASSES = ['general', 'student_data', 'sales', 'tech_support', 'pedagogy', 'complex'] as const
export type IntentClass = (typeof INTENT_CLASSES)[number]
export const INTENT_LABEL_AR: Record<IntentClass, string> = {
  general: 'محادثة عامة',
  student_data: 'بيانات التلميذ والاشتراك',
  sales: 'الدورات والأسعار',
  tech_support: 'الدعم التقني',
  pedagogy: 'أسئلة تعليمية ومراجعة',
  complex: 'حالات معقدة'
}

const providerSchema = z.object({
  id: z.string().regex(/^[a-z0-9_-]{2,32}$/),
  kind: z.enum(['claude_mcp', 'anthropic', 'openai', 'gemini', 'deepseek', 'ollama']),
  label: z.string().min(1).max(60),
  model: z.string().max(120),
  baseUrl: z.string().url().optional(),
  enabled: z.boolean(),
  paid: z.boolean(),
  paidApprovedAt: z.string().datetime().nullable().optional(),
  inputUsdPerMTok: z.number().min(0).max(1000),
  outputUsdPerMTok: z.number().min(0).max(1000),
  dailyCapUsd: z.number().min(0).max(10_000).nullable().optional()
})

export const engineSettingsSchema = z
  .object({
    providers: z.array(providerSchema).min(1).max(20),
    primary: z.string(),
    fallback: z.string().nullable(),
    /** التحويل التلقائي إلى الاحتياطي مسموح مسبقًا؟ */
    failoverAllowed: z.boolean(),
    /** محرك خاص لكل نوع استفسار (اختياري) */
    intentRoutes: z.record(z.enum(INTENT_CLASSES), z.string()).default({}),
    /** المفتاح العام: false = لا يُستدعى أي محرك مدفوع إطلاقًا */
    paidEnabled: z.boolean(),
    dailyCapUsd: z.number().min(0).max(10_000),
    monthlyCapUsd: z.number().min(0).max(100_000),
    /** كم تنتظر المحادثة إشراف Claude عبر MCP قبل الانتقال للمحرك التالي */
    claudeMcpTimeoutMinutes: z.number().int().min(1).max(1440)
  })
  .superRefine((s, ctx) => {
    const ids = new Set(s.providers.map((p) => p.id))
    if (ids.size !== s.providers.length) ctx.addIssue({ code: 'custom', message: 'معرّفات المحركات مكرّرة' })
    for (const [k, v] of [['primary', s.primary], ['fallback', s.fallback], ...Object.entries(s.intentRoutes).map(([i, v]) => [`intentRoutes.${i}`, v])] as [string, string | null][])
      if (v && !ids.has(v)) ctx.addIssue({ code: 'custom', path: [k], message: `محرك غير معروف: ${v}` })
    if (s.fallback && s.fallback === s.primary) ctx.addIssue({ code: 'custom', path: ['fallback'], message: 'الاحتياطي هو نفسه الرئيسي' })
    for (const p of s.providers) {
      if (p.kind === 'claude_mcp' || p.kind === 'ollama') {
        if (p.paid) ctx.addIssue({ code: 'custom', path: ['providers', p.id], message: `${p.kind} ليس مدفوعًا بالاستعمال` })
      } else if (!p.paid) ctx.addIssue({ code: 'custom', path: ['providers', p.id], message: `${p.kind} محرك API مدفوع` })
      if (p.kind !== 'claude_mcp' && !p.model) ctx.addIssue({ code: 'custom', path: ['providers', p.id, 'model'], message: 'اختر النموذج' })
    }
  })

export type EngineSettings = z.infer<typeof engineSettingsSchema>

/**
 * الإعداد الافتراضي — الأولوية التي طلبها المدير:
 * 1) Claude عبر MCP والاشتراك (إشراف)  2) Ollama محليًا  3) API مدفوعة: موجودة لكنها مطفأة وغير معتمدة.
 */
export const DEFAULT_ENGINE_SETTINGS: EngineSettings = {
  providers: [
    { id: 'claude-mcp', kind: 'claude_mcp', label: 'Claude (الاشتراك عبر MCP)', model: '', enabled: true, paid: false, paidApprovedAt: null, inputUsdPerMTok: 0, outputUsdPerMTok: 0 },
    { id: 'ollama-qwen', kind: 'ollama', label: 'Qwen محليًا (Ollama)', model: 'qwen2.5:7b-instruct', baseUrl: 'http://ollama:11434/v1', enabled: false, paid: false, paidApprovedAt: null, inputUsdPerMTok: 0, outputUsdPerMTok: 0 },
    { id: 'ollama-llama', kind: 'ollama', label: 'Llama محليًا (Ollama)', model: 'llama3.1:8b-instruct', baseUrl: 'http://ollama:11434/v1', enabled: false, paid: false, paidApprovedAt: null, inputUsdPerMTok: 0, outputUsdPerMTok: 0 },
    { id: 'claude-api', kind: 'anthropic', label: 'Claude API', model: 'claude-sonnet-5-5', enabled: false, paid: true, paidApprovedAt: null, inputUsdPerMTok: 0, outputUsdPerMTok: 0 },
    { id: 'openai', kind: 'openai', label: 'OpenAI API', model: 'set-in-dashboard', enabled: false, paid: true, paidApprovedAt: null, inputUsdPerMTok: 0, outputUsdPerMTok: 0 },
    { id: 'gemini', kind: 'gemini', label: 'Google Gemini API', model: 'set-in-dashboard', enabled: false, paid: true, paidApprovedAt: null, inputUsdPerMTok: 0, outputUsdPerMTok: 0 },
    { id: 'deepseek', kind: 'deepseek', label: 'DeepSeek API', model: 'set-in-dashboard', enabled: false, paid: true, paidApprovedAt: null, inputUsdPerMTok: 0, outputUsdPerMTok: 0 }
  ],
  primary: 'claude-mcp',
  fallback: 'ollama-qwen',
  failoverAllowed: true,
  intentRoutes: {},
  paidEnabled: false,
  dailyCapUsd: 2,
  monthlyCapUsd: 40,
  claudeMcpTimeoutMinutes: 30
}
