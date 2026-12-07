import { describe, expect, it, vi } from 'vitest'
import { netbeopenSender } from '@/server/lib/sms'
import { normalizeDzMobile, smsSegments } from '@/server/services/promo-sms.service'

describe('promo sms helpers', () => {
  it('normalizes algerian mobiles and rejects others', () => {
    expect(normalizeDzMobile('+213 661 23 45 67')).toBe('0661234567')
    expect(normalizeDzMobile('00213550808122')).toBe('0550808122')
    expect(normalizeDzMobile('0560097169')).toBe('0560097169')
    expect(normalizeDzMobile('0212345678')).toBeNull()
    expect(normalizeDzMobile(null)).toBeNull()
  })
  it('counts segments (UCS-2 70/67, GSM 160/153)', () => {
    expect(smsSegments('a'.repeat(160)).segments).toBe(1)
    expect(smsSegments('a'.repeat(161)).segments).toBe(2)
    expect(smsSegments('ا'.repeat(70)).segments).toBe(1)
    expect(smsSegments('ا'.repeat(71)).segments).toBe(2)
    expect(smsSegments('ا'.repeat(135)).segments).toBe(3)
    expect(smsSegments('').segments).toBe(0)
  })
})

describe('netbeopen batch', () => {
  it('dedupes, chunks by 1000 and posts to /messages/batch', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    const s = netbeopenSender('tok', { baseUrl: 'https://x.test', fetchImpl: fetchImpl as unknown as typeof fetch })
    const phones = Array.from({ length: 2300 }, (_, i) => `05${String(10000000 + i)}`)
    const r = await s.sendBatch([...phones, phones[0] as string], 'نص')
    expect(r).toEqual({ chunks: 3, recipients: 2300 })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://x.test/api/v1/messages/batch')
    expect(JSON.parse(init.body as string).to).toHaveLength(1000)
  })
})
