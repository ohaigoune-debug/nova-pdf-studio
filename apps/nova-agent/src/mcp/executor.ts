/**
 * MCP كطبقة مركزية مستقلة عن المحركات: منفّذ الأدوات الوحيد.
 * يستعمله خادم MCP (لتطبيقات Claude) ويستعمله كل محرك API/محلي بالطريقة نفسها:
 *   authorize() ← المنصة (backend) ← تنقية المخرجات بمخطط zod ← سجل mcp_calls.
 * لا يوجد مسار آخر يصل به نموذج إلى بيانات المنصة.
 */
import { authorize, DENY_MESSAGE_AR, type CallContext } from '../policy/authorize.js'
import { redact } from '../policy/redact.js'

export interface ToolBackend {
  /** ينفّذ الأداة في المنصة (بوابة HMAC). studentId من المنحة فقط. */
  call(tool: string, input: unknown, meta: { studentId: string | null; ctx: CallContext }): Promise<unknown>
}

export interface McpCallLog {
  tool: string
  caller: CallContext['caller']
  conversationId: string | null
  providerId: string | null
  outcome: 'ok' | 'denied' | 'error'
  denyReason: string | null
  inputRedacted: string
  durationMs: number
  at: Date
}

export interface CallLogger {
  log(entry: McpCallLog): void | Promise<void>
}

export interface ToolResult {
  ok: boolean
  /** النص الذي يُعاد للنموذج (JSON أو رسالة رفض) */
  content: string
  denyReason?: string
}

export async function executeTool(name: string, args: unknown, ctx: CallContext, backend: ToolBackend, logger: CallLogger, providerId: string | null = null): Promise<ToolResult> {
  const started = Date.now()
  const base = { tool: name, caller: ctx.caller, conversationId: ctx.conversationId ?? null, providerId, inputRedacted: redact(JSON.stringify(args ?? {})).slice(0, 2000), at: new Date(started) }
  const authz = authorize(name, args, ctx)
  if (!authz.ok) {
    await logger.log({ ...base, outcome: 'denied', denyReason: authz.reason, durationMs: Date.now() - started })
    return { ok: false, content: JSON.stringify({ error: authz.reason, message: DENY_MESSAGE_AR[authz.reason], ...(authz.detail ? { detail: authz.detail } : {}) }), denyReason: authz.reason }
  }
  try {
    const raw = await backend.call(name, authz.input, { studentId: authz.studentId, ctx })
    // المخرجات تمر بالمخطط: أي حقل زائد من المنصة (هاتف كامل، معرّف داخلي…) يُحذف قبل وصوله للنموذج
    const out = authz.tool.output.safeParse(raw)
    if (!out.success) throw new Error(`مخرجات ${name} لا تطابق المخطط`)
    await logger.log({ ...base, outcome: 'ok', denyReason: null, durationMs: Date.now() - started })
    return { ok: true, content: JSON.stringify(out.data) }
  } catch (e) {
    await logger.log({ ...base, outcome: 'error', denyReason: redact((e as Error).message).slice(0, 200), durationMs: Date.now() - started })
    return { ok: false, content: JSON.stringify({ error: 'TOOL_FAILED', message: 'تعذّر جلب المعلومة الآن. لا تخمّن؛ اعرض التحويل إلى موظف.' }) }
  }
}
