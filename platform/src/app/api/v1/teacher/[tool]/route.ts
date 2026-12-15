export const dynamic = 'force-dynamic'

import { getDb } from '@/server/db/client'
import { verifyAgentRequest } from '@/server/lib/agent-hmac'
import { isAppError } from '@/server/lib/errors'
import { consumeNonce } from '@/server/services/agent-gateway.service'
import { runTeacherTool, TEACHER_TOOLS } from '@/server/services/teacher-gateway.service'

/**
 * POST /api/v1/teacher/{tool} — بوابة NOVA Teacher (الأستاذ الذكي).
 * توقيع HMAC بمفتاح NOVA_TEACHER_SERVICE_KEY (مستقل عن مفتاح Nova Agent) + nonce لا يتكرر.
 * الجسم: { input }. غياب المفتاح ⇒ 503 (البوابة مطفأة) دون أي أثر على بقية المنصة.
 */
const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })

export async function POST(req: Request, ctx: { params: Promise<{ tool: string }> }) {
  const key = process.env.NOVA_TEACHER_SERVICE_KEY ?? ''
  if (key.length < 32) return json(503, { ok: false, error: 'GATEWAY_DISABLED' })
  const { tool } = await ctx.params
  if (!(TEACHER_TOOLS as readonly string[]).includes(tool)) return json(404, { ok: false, error: 'UNKNOWN_TOOL' })
  const raw = await req.text()
  if (raw.length > 64_000) return json(413, { ok: false, error: 'TOO_LARGE' })
  const path = new URL(req.url).pathname
  const v = verifyAgentRequest(key, req.headers, 'POST', path, raw)
  if (!v.ok) return json(401, { ok: false, error: 'UNAUTHORIZED' })
  const db = await getDb()
  if (!(await consumeNonce(db, `t:${v.nonce}`))) return json(401, { ok: false, error: 'REPLAY' })

  let body: { input?: unknown }
  try {
    body = JSON.parse(raw || '{}')
  } catch {
    return json(400, { ok: false, error: 'BAD_JSON' })
  }
  const input = body.input && typeof body.input === 'object' ? (body.input as Record<string, unknown>) : {}
  try {
    return json(200, { ok: true, data: await runTeacherTool(db, key, tool, input) })
  } catch (e) {
    if (isAppError(e)) return json(e.status === 404 ? 404 : e.status === 409 ? 409 : 400, { ok: false, error: e.code, details: e.details })
    console.error('[teacher-gateway]', tool, (e as Error).message)
    return json(500, { ok: false, error: 'INTERNAL' })
  }
}
