/**
 * توقيع الطلبات بين Nova Agent والمنصة — نسخة مطابقة حرفيًا لـ apps/nova-agent/src/platform/hmac.ts
 * (الطرفان يجب أن يحسبا القيمة نفسها؛ اختبار الطرفين يتحقق من ذلك).
 * التوقيع = HMAC-SHA256(key, ts \n nonce \n METHOD \n path \n sha256(body))، ونافذة ±5 دقائق.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

export const AGENT_MAX_SKEW_MS = 5 * 60_000

export function agentCanonical(ts: string, nonce: string, method: string, path: string, body: string): string {
  const bodyHash = createHash('sha256').update(body).digest('hex')
  return `${ts}\n${nonce}\n${method.toUpperCase()}\n${path}\n${bodyHash}`
}

export type AgentVerifyResult = { ok: true; nonce: string } | { ok: false; reason: 'MISSING' | 'SKEW' | 'BAD_SIGNATURE' }

export function verifyAgentRequest(key: string, headers: { get(name: string): string | null }, method: string, path: string, body: string, now = Date.now()): AgentVerifyResult {
  const ts = headers.get('x-nova-ts')
  const nonce = headers.get('x-nova-nonce')
  const sig = headers.get('x-nova-signature')
  if (!ts || !nonce || !sig || !key || !/^[\w-]{8,80}$/.test(nonce)) return { ok: false, reason: 'MISSING' }
  if (!/^\d+$/.test(ts) || Math.abs(now - Number(ts)) > AGENT_MAX_SKEW_MS) return { ok: false, reason: 'SKEW' }
  const expected = createHmac('sha256', key).update(agentCanonical(ts, nonce, method, path, body)).digest()
  const given = Buffer.from(/^[0-9a-f]{64}$/i.test(sig) ? sig : '', 'hex')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'BAD_SIGNATURE' }
  return { ok: true, nonce }
}
