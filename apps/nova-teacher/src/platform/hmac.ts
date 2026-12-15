/**
 * توقيع الطلبات بين NOVA Teacher وبوابة المنصة (/api/v1/teacher/*) — نسخة مطابقة لملف Nova Agent.
 * التوقيع = HMAC-SHA256(key, `${ts}\n${method}\n${path}\n${sha256(body)}`)، ونافذة إعادة ±5 دقائق،
 * و nonce يُرفض تكراره في المنصة. الطرفان يستعملان هذا الملف نفسه.
 */
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'

export const MAX_SKEW_MS = 5 * 60_000

function canonical(ts: string, nonce: string, method: string, path: string, body: string): string {
  const bodyHash = createHash('sha256').update(body).digest('hex')
  return `${ts}\n${nonce}\n${method.toUpperCase()}\n${path}\n${bodyHash}`
}

export function signRequest(key: string, method: string, path: string, body = '', now = Date.now()) {
  const ts = String(now)
  const nonce = randomUUID()
  const sig = createHmac('sha256', key).update(canonical(ts, nonce, method, path, body)).digest('hex')
  return { 'x-nova-ts': ts, 'x-nova-nonce': nonce, 'x-nova-signature': sig }
}

export type VerifyResult = { ok: true; nonce: string } | { ok: false; reason: 'MISSING' | 'SKEW' | 'BAD_SIGNATURE' }

export function verifyRequest(key: string, headers: Record<string, string | undefined>, method: string, path: string, body = '', now = Date.now()): VerifyResult {
  const ts = headers['x-nova-ts']
  const nonce = headers['x-nova-nonce']
  const sig = headers['x-nova-signature']
  if (!ts || !nonce || !sig || !key) return { ok: false, reason: 'MISSING' }
  if (!/^\d+$/.test(ts) || Math.abs(now - Number(ts)) > MAX_SKEW_MS) return { ok: false, reason: 'SKEW' }
  const expected = createHmac('sha256', key).update(canonical(ts, nonce, method, path, body)).digest()
  const given = Buffer.from(sig, 'hex')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'BAD_SIGNATURE' }
  return { ok: true, nonce }
}
