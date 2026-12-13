/**
 * عميل بوابة المنصة (/api/v1/agent/{tool}). كل طلب موقّع HMAC بمفتاح الخدمة + nonce جديد.
 * لا يمرّر معرّف تلميذ أبدًا: مرجع المحادثة فقط، والمنصة تستنتج التلميذ من المنحة.
 */
import type { FetchLike } from '../ai/types.js'
import { signRequest } from './hmac.js'

export class PlatformError extends Error {
  constructor(
    readonly code: string,
    readonly status: number
  ) {
    super(`platform ${status}: ${code}`)
  }
}

export interface PlatformClient {
  call(tool: string, conversationRef: string, input: unknown, channel?: string): Promise<unknown>
  grantStatus(conversationRef: string): Promise<{ verified: boolean; expiresAt: string | null }>
}

export function platformClient(opts: { baseUrl: string; serviceKey: string; fetchImpl?: FetchLike; timeoutMs?: number }): PlatformClient {
  const base = opts.baseUrl.replace(/\/+$/, '')
  const f = opts.fetchImpl ?? fetch
  async function call(tool: string, conversationRef: string, input: unknown, channel?: string) {
    if (!/^[a-z_]{3,60}$/.test(tool)) throw new PlatformError('UNKNOWN_TOOL', 400)
    const path = `/api/v1/agent/${tool}`
    const body = JSON.stringify({ conversationRef, channel, input: input ?? {} })
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 10_000)
    try {
      const res = await f(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...signRequest(opts.serviceKey, 'POST', path, body) }, body, signal: ctl.signal })
      const j = (await res.json().catch(() => ({}))) as { ok?: boolean; data?: unknown; error?: string }
      if (!res.ok || !j.ok) throw new PlatformError(j.error ?? 'HTTP_ERROR', res.status)
      return j.data
    } finally {
      clearTimeout(t)
    }
  }
  return {
    call,
    grantStatus: async (conversationRef) => (await call('grant_status', conversationRef, {})) as { verified: boolean; expiresAt: string | null }
  }
}
