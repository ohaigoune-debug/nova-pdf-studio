export const dynamic = 'force-dynamic'

import { getDb } from '@/server/db/client'
import { verifyAgentRequest } from '@/server/lib/agent-hmac'
import { isAppError } from '@/server/lib/errors'
import { claimTelegramCode, claimTelegramPhone, telegramRecipients, telegramStats, unlinkTelegram } from '@/server/services/telegram-link.service'
import { consumeNonce, createVerifyLink, grantFor, PUBLIC_TOOLS, revokeGrants, runPublicTool, runStudentTool, STUDENT_TOOLS, type AgentChannel } from '@/server/services/agent-gateway.service'

/**
 * POST /api/v1/agent/{tool} — بوابة Nova Agent (قراءة فقط + فتح تذكرة).
 * لا كوكي ولا جلسة: توقيع HMAC بمفتاح NOVA_AGENT_SERVICE_KEY + nonce لا يتكرر.
 * الجسم: { conversationRef, channel?, input }. التلميذ يُستنتج من منحة المحادثة وحدها.
 * غياب المفتاح ⇒ 503 (البوابة مطفأة) دون أي أثر على بقية المنصة.
 */
const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })

export async function POST(req: Request, ctx: { params: Promise<{ tool: string }> }) {
  const key = process.env.NOVA_AGENT_SERVICE_KEY ?? ''
  if (key.length < 32) return json(503, { ok: false, error: 'GATEWAY_DISABLED' })
  const { tool } = await ctx.params
  const raw = await req.text()
  if (raw.length > 32_000) return json(413, { ok: false, error: 'TOO_LARGE' })
  const path = new URL(req.url).pathname
  const v = verifyAgentRequest(key, req.headers, 'POST', path, raw)
  if (!v.ok) return json(401, { ok: false, error: 'UNAUTHORIZED' })
  const db = await getDb()
  if (!(await consumeNonce(db, v.nonce))) return json(401, { ok: false, error: 'REPLAY' })

  let body: { conversationRef?: unknown; channel?: unknown; input?: unknown }
  try {
    body = JSON.parse(raw || '{}')
  } catch {
    return json(400, { ok: false, error: 'BAD_JSON' })
  }
  const conversationRef = typeof body.conversationRef === 'string' ? body.conversationRef : ''
  const input = body.input && typeof body.input === 'object' ? (body.input as Record<string, unknown>) : {}
  const baseUrl = (process.env.APP_URL && /^https:\/\//.test(process.env.APP_URL) ? process.env.APP_URL : 'https://madrasadz.com').replace(/\/+$/, '')

  try {
    if (tool === 'verify_student_identity') {
      const channel = (['facebook', 'instagram', 'platform'] as const).find((c) => c === body.channel) ?? 'facebook'
      return json(200, { ok: true, data: await createVerifyLink(db, { conversationRef, channel: channel as AgentChannel, baseUrl }) })
    }
    if (tool === 'grant_status') {
      const g = conversationRef ? await grantFor(db, conversationRef) : null
      // لا يُعاد معرّف التلميذ: Nova Agent يحتاج «متحقَّق أم لا» ومتى ينتهي فقط
      return json(200, { ok: true, data: { verified: Boolean(g), expiresAt: g?.expiresAt.toISOString() ?? null } })
    }
    if (tool === 'revoke_grant') {
      if (conversationRef) await revokeGrants(db, conversationRef)
      return json(200, { ok: true, data: { ok: true } })
    }
    // بوت تليغرام (15 ديسمبر 2026): ربط الحساب والرسائل الجماعية — لا مرجع محادثة
    if (tool === 'telegram_claim_code') return json(200, { ok: true, data: await claimTelegramCode(db, { code: String(input.code ?? ''), tgUserId: String(input.tgUserId ?? ''), chatId: String(input.chatId ?? '') }) })
    if (tool === 'telegram_claim_phone') return json(200, { ok: true, data: await claimTelegramPhone(db, { phone: String(input.phone ?? ''), tgUserId: String(input.tgUserId ?? ''), chatId: String(input.chatId ?? '') }) })
    if (tool === 'telegram_unlink') return json(200, { ok: true, data: await unlinkTelegram(db, String(input.tgUserId ?? '')) })
    if (tool === 'telegram_recipients') return json(200, { ok: true, data: await telegramRecipients(db, input.audience === 'active' ? 'active' : 'all') })
    if (tool === 'telegram_stats') return json(200, { ok: true, data: await telegramStats(db) })
    if ((PUBLIC_TOOLS as readonly string[]).includes(tool)) return json(200, { ok: true, data: await runPublicTool(db, tool, input, baseUrl) })
    if ((STUDENT_TOOLS as readonly string[]).includes(tool)) {
      const g = conversationRef ? await grantFor(db, conversationRef) : null
      if (!g) return json(403, { ok: false, error: 'NOT_VERIFIED' })
      return json(200, { ok: true, data: await runStudentTool(db, tool, g.studentId, input) })
    }
    return json(404, { ok: false, error: 'UNKNOWN_TOOL' })
  } catch (e) {
    if (isAppError(e)) return json(e.status === 404 ? 404 : 400, { ok: false, error: e.code })
    console.error('[agent-gateway]', tool, (e as Error).message)
    return json(500, { ok: false, error: 'INTERNAL' })
  }
}
