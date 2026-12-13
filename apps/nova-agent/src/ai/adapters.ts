/**
 * محوّلات المحركات: كل محوّل يترجم Turn[] المحايدة إلى صيغة واجهته الرسمية ويعيد ChatResponse موحّدة.
 *
 *  anthropic  → POST {base}/v1/messages                      (x-api-key, anthropic-version)
 *  openai     → POST {base}/v1/chat/completions               (Bearer)          base افتراضي api.openai.com
 *  deepseek   → POST {base}/chat/completions                  (Bearer)          واجهة متوافقة مع OpenAI
 *  ollama     → POST {base}/v1/chat/completions               (بلا مفتاح)       Qwen / Llama محليًا
 *  gemini     → POST {base}/v1beta/models/{model}:generateContent (x-goog-api-key)
 *  claude_mcp → ليس نداءً آليًا: انظر engine.ts (إشراف عبر الموصل في تطبيقات Claude)
 *
 * بلا SDK (fetch فقط) — كبقية مزوّدات المنصة.
 */
import type { AIProvider, ChatRequest, ChatResponse, FetchLike, ProviderConfig, ToolCall, Turn } from './types.js'
import { ProviderError } from './types.js'

const DEFAULT_BASE: Record<string, string> = {
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com',
  ollama: 'http://ollama:11434/v1',
  gemini: 'https://generativelanguage.googleapis.com'
}

function baseOf(c: ProviderConfig): string {
  return (c.baseUrl || DEFAULT_BASE[c.kind] || '').replace(/\/+$/, '')
}

async function post(c: ProviderConfig, f: FetchLike, url: string, headers: Record<string, string>, body: unknown, timeoutMs = 45_000): Promise<unknown> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  let res: Response
  try {
    res = await f(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctl.signal })
  } catch (e) {
    throw new ProviderError(c.id, (e as Error).name === 'AbortError' ? 'timeout' : 'unavailable', `${c.id}: ${(e as Error).message}`)
  } finally {
    clearTimeout(timer)
  }
  const text = await res.text()
  if (!res.ok) {
    const kind = res.status === 401 || res.status === 403 ? 'auth' : res.status === 429 ? (/quota|insufficient|billing|credit/i.test(text) ? 'quota' : 'rate_limit') : res.status === 402 ? 'quota' : 'unavailable'
    // لا نعيد جسم الخطأ كاملًا (قد يحوي معطيات) — 200 حرف تكفي للتشخيص
    throw new ProviderError(c.id, kind, `${c.id} HTTP ${res.status}: ${text.slice(0, 200)}`, res.status)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new ProviderError(c.id, 'bad_response', `${c.id}: ردّ ليس JSON`)
  }
}

function needKey(c: ProviderConfig): string {
  if (!c.apiKey) throw new ProviderError(c.id, 'config', `${c.id}: لا مفتاح API مضبوط`)
  return c.apiKey
}

const safeJson = (s: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(s || '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}

// ───────────── Anthropic ─────────────
type ABlock = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: unknown } | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean }

export function toAnthropicMessages(turns: Turn[]) {
  const out: { role: 'user' | 'assistant'; content: ABlock[] }[] = []
  const push = (role: 'user' | 'assistant', block: ABlock) => {
    const last = out[out.length - 1]
    if (last && last.role === role) last.content.push(block)
    else out.push({ role, content: [block] })
  }
  for (const t of turns) {
    if (t.role === 'user') push('user', { type: 'text', text: t.text })
    else if (t.role === 'tool') push('user', { type: 'tool_result', tool_use_id: t.callId, content: t.result, ...(t.isError ? { is_error: true } : {}) })
    else {
      if (t.text) push('assistant', { type: 'text', text: t.text })
      for (const c of t.toolCalls ?? []) push('assistant', { type: 'tool_use', id: c.id, name: c.name, input: c.args })
    }
  }
  return out
}

export function anthropicProvider(config: ProviderConfig, f: FetchLike = fetch): AIProvider {
  return {
    config,
    async chat(req: ChatRequest): Promise<ChatResponse> {
      const r = (await post(
        config,
        f,
        `${baseOf(config)}/v1/messages`,
        { 'x-api-key': needKey(config), 'anthropic-version': '2023-06-01' },
        { model: config.model, system: req.system, max_tokens: req.maxTokens, messages: toAnthropicMessages(req.turns), tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) },
        req.timeoutMs
      )) as { content?: ABlock[]; usage?: { input_tokens?: number; output_tokens?: number } }
      if (!Array.isArray(r.content)) throw new ProviderError(config.id, 'bad_response', 'Anthropic: لا content')
      const text = r.content.filter((b): b is { type: 'text'; text: string } => b.type === 'text').map((b) => b.text).join('\n') || null
      const toolCalls: ToolCall[] = r.content.filter((b): b is Extract<ABlock, { type: 'tool_use' }> => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, args: (b.input as Record<string, unknown>) ?? {} }))
      return { text, toolCalls, usage: { inputTokens: r.usage?.input_tokens ?? 0, outputTokens: r.usage?.output_tokens ?? 0 } }
    }
  }
}

// ───────────── OpenAI-متوافق (OpenAI / DeepSeek / Ollama) ─────────────
export function toOpenAiMessages(system: string, turns: Turn[]) {
  const msgs: Record<string, unknown>[] = [{ role: 'system', content: system }]
  for (const t of turns) {
    if (t.role === 'user') msgs.push({ role: 'user', content: t.text })
    else if (t.role === 'tool') msgs.push({ role: 'tool', tool_call_id: t.callId, content: t.result })
    else
      msgs.push({
        role: 'assistant',
        content: t.text ?? null,
        ...(t.toolCalls?.length ? { tool_calls: t.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) } : {})
      })
  }
  return msgs
}

export function openAiCompatibleProvider(config: ProviderConfig, f: FetchLike = fetch): AIProvider {
  return {
    config,
    async chat(req: ChatRequest): Promise<ChatResponse> {
      const headers: Record<string, string> = config.kind === 'ollama' && !config.apiKey ? {} : { authorization: `Bearer ${needKey(config)}` }
      const r = (await post(
        config,
        f,
        `${baseOf(config)}/chat/completions`,
        headers,
        {
          model: config.model,
          messages: toOpenAiMessages(req.system, req.turns),
          max_tokens: req.maxTokens,
          ...(req.tools.length ? { tools: req.tools.map((t) => ({ type: 'function', function: t })), tool_choice: 'auto' } : {})
        },
        // المحلي على معالج دون بطاقة رسومية أبطأ: مهلة أطول
        req.timeoutMs ?? (config.kind === 'ollama' ? 150_000 : undefined)
      )) as { choices?: { message?: { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } }
      const m = r.choices?.[0]?.message
      if (!m) throw new ProviderError(config.id, 'bad_response', `${config.id}: لا choices`)
      const toolCalls: ToolCall[] = (m.tool_calls ?? []).map((c, i) => ({ id: c.id || `call_${i}`, name: c.function?.name ?? '', args: safeJson(c.function?.arguments ?? '{}') }))
      return { text: m.content || null, toolCalls, usage: { inputTokens: r.usage?.prompt_tokens ?? 0, outputTokens: r.usage?.completion_tokens ?? 0 } }
    }
  }
}

// ───────────── Google Gemini ─────────────
export function toGeminiContents(turns: Turn[]) {
  const out: { role: 'user' | 'model'; parts: Record<string, unknown>[] }[] = []
  const push = (role: 'user' | 'model', part: Record<string, unknown>) => {
    const last = out[out.length - 1]
    if (last && last.role === role) last.parts.push(part)
    else out.push({ role, parts: [part] })
  }
  for (const t of turns) {
    if (t.role === 'user') push('user', { text: t.text })
    else if (t.role === 'tool') push('user', { functionResponse: { name: t.name, response: t.isError ? { error: t.result } : { result: safeJson(t.result) } } })
    else {
      if (t.text) push('model', { text: t.text })
      for (const c of t.toolCalls ?? []) push('model', { functionCall: { name: c.name, args: c.args } })
    }
  }
  return out
}

export function geminiProvider(config: ProviderConfig, f: FetchLike = fetch): AIProvider {
  return {
    config,
    async chat(req: ChatRequest): Promise<ChatResponse> {
      const r = (await post(
        config,
        f,
        `${baseOf(config)}/v1beta/models/${encodeURIComponent(config.model)}:generateContent`,
        { 'x-goog-api-key': needKey(config) },
        {
          systemInstruction: { parts: [{ text: req.system }] },
          contents: toGeminiContents(req.turns),
          ...(req.tools.length ? { tools: [{ functionDeclarations: req.tools }] } : {}),
          generationConfig: { maxOutputTokens: req.maxTokens }
        },
        req.timeoutMs
      )) as { candidates?: { content?: { parts?: { text?: string; functionCall?: { name?: string; args?: Record<string, unknown> } }[] } }[]; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } }
      const parts = r.candidates?.[0]?.content?.parts
      if (!parts) throw new ProviderError(config.id, 'bad_response', 'Gemini: لا candidates')
      const text = parts.filter((p) => p.text).map((p) => p.text).join('\n') || null
      // Gemini لا يعطي معرّفًا للنداء: نولّده، والربط بالنتيجة يتم بالاسم
      const toolCalls: ToolCall[] = parts.filter((p) => p.functionCall).map((p, i) => ({ id: `gem_${i}_${p.functionCall!.name}`, name: p.functionCall!.name ?? '', args: p.functionCall!.args ?? {} }))
      return { text, toolCalls, usage: { inputTokens: r.usageMetadata?.promptTokenCount ?? 0, outputTokens: r.usageMetadata?.candidatesTokenCount ?? 0 } }
    }
  }
}

export function createProvider(config: ProviderConfig, f: FetchLike = fetch): AIProvider | null {
  switch (config.kind) {
    case 'anthropic':
      return anthropicProvider(config, f)
    case 'openai':
    case 'deepseek':
    case 'ollama':
      return openAiCompatibleProvider(config, f)
    case 'gemini':
      return geminiProvider(config, f)
    case 'claude_mcp':
      return null // غير متزامن: يعالجه المحرك كمسار «إشراف»
  }
}
