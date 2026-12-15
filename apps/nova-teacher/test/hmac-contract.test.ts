import { describe, expect, it } from 'vitest'
// نسخة المنصة الحقيقية من التحقق — كي لا يختلف الطرفان أبدًا
import { verifyAgentRequest } from '../../../platform/src/server/lib/agent-hmac.js'
import { signRequest } from '../src/platform/hmac.js'

describe('عقد التوقيع مع المنصة', () => {
  it('توقيع NOVA Teacher يقبله تحقق المنصة، ويُرفض بمفتاح آخر أو بجسم معدَّل', () => {
    const key = 'a'.repeat(64)
    const path = '/api/v1/teacher/list_new_comments'
    const body = JSON.stringify({ input: { limit: 50 } })
    const h = signRequest(key, 'POST', path, body)
    const headers = new Headers(h)
    expect(verifyAgentRequest(key, headers, 'POST', path, body).ok).toBe(true)
    expect(verifyAgentRequest('b'.repeat(64), headers, 'POST', path, body).ok).toBe(false)
    expect(verifyAgentRequest(key, headers, 'POST', path, body + ' ').ok).toBe(false)
    expect(verifyAgentRequest(key, headers, 'POST', '/api/v1/agent/list_new_comments', body).ok).toBe(false)
  })
})
