/**
 * طبقة تجريد المحركات (AI Provider Abstraction Layer).
 *
 * المحادثة تُحفظ بصيغة محايدة (Turn[]) لا تخص أي محرك؛ كل محوّل يترجمها لصيغة محركه عند النداء.
 * لذلك تغيير المحرك في منتصف المحادثة لا يضيّع السياق، ومنطق الأعمال والأدوات لا يتغيّر.
 */

export type ProviderKind = 'claude_mcp' | 'anthropic' | 'openai' | 'gemini' | 'deepseek' | 'ollama'

export interface ToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

export type Turn =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string | null; toolCalls?: ToolCall[] }
  | { role: 'tool'; callId: string; name: string; result: string; isError?: boolean }

/** أداة كما تُعرض على أي محرك: الاسم والوصف ومخطط JSON للمدخلات */
export interface ToolSpec {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface ChatRequest {
  system: string
  turns: Turn[]
  tools: ToolSpec[]
  maxTokens: number
  timeoutMs?: number
}

export interface ChatResponse {
  text: string | null
  toolCalls: ToolCall[]
  usage: { inputTokens: number; outputTokens: number }
}

/** ما تحفظه لوحة التحكم عن كل محرك (المفتاح نفسه مشفّر في القاعدة، هنا مرجعه فقط) */
export interface ProviderConfig {
  id: string
  kind: ProviderKind
  label: string
  model: string
  baseUrl?: string
  /** يُملأ عند النداء من خزنة الأسرار — لا يُعاد إلى الواجهة أبدًا */
  apiKey?: string
  enabled: boolean
  /** محرك يُدفع لكل استعمال (API) */
  paid: boolean
  /** لا يعمل محرك مدفوع إلا بعد موافقة صريحة من المدير (تاريخها ومعرّفه) */
  paidApprovedAt?: string | null
  /** دولار لكل مليون رمز، يدخلها المدير من صفحة أسعار المزوّد */
  inputUsdPerMTok: number
  outputUsdPerMTok: number
  /** سقف خاص بهذا المحرك (اختياري) */
  dailyCapUsd?: number | null
}

export class ProviderError extends Error {
  constructor(
    readonly providerId: string,
    readonly kind: 'auth' | 'rate_limit' | 'quota' | 'timeout' | 'unavailable' | 'bad_response' | 'config',
    message: string,
    readonly status?: number
  ) {
    super(message)
  }
}

export interface AIProvider {
  readonly config: ProviderConfig
  chat(req: ChatRequest): Promise<ChatResponse>
}

export type FetchLike = typeof fetch
