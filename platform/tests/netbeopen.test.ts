import { describe, expect, it, vi } from 'vitest'
import { netbeopenSender, toLocalAlgerian, SmsError } from '@/server/lib/sms'

const ok = () => new Response('{}', { status: 200 })

describe('netbeopen sender', () => {
  it('converts phones to local format', () => {
    expect(toLocalAlgerian('+213661234567')).toBe('0661234567')
    expect(toLocalAlgerian('213661234567')).toBe('0661234567')
    expect(toLocalAlgerian('0661234567')).toBe('0661234567')
    expect(toLocalAlgerian('661234567')).toBe('0661234567')
  })

  it('posts free text with bearer token, sender and client_ref', async () => {
    const fetchImpl = vi.fn(async () => ok())
    const s = netbeopenSender('tok_secret', { baseUrl: 'https://example.test', sender: 'MADRASADZ', fetchImpl: fetchImpl as unknown as typeof fetch })
    await s.send({ to: '+213661234567', text: 'مرحبا' })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://example.test/api/v1/messages')
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer tok_secret')
    const body = JSON.parse(init.body as string)
    expect(body.to).toEqual(['0661234567'])
    expect(body.sender).toBe('MADRASADZ')
    expect(body.text).toBe('مرحبا')
    expect(body.client_ref).toMatch(/^msd-/)
    expect(url).not.toContain('tok_secret')
  })

  it('retries 429 with the same client_ref', async () => {
    const calls: string[] = []
    const fetchImpl = vi.fn(async (_u: string, init?: RequestInit) => {
      calls.push(JSON.parse(init?.body as string).client_ref)
      return calls.length === 1 ? new Response('{}', { status: 429, headers: { 'retry-after': '1' } }) : ok()
    })
    const sleep = vi.fn(async () => {})
    const s = netbeopenSender('k12345678', { baseUrl: 'https://example.test', fetchImpl: fetchImpl as unknown as typeof fetch, sleep })
    await s.send({ to: '0661234567', text: 'x' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(calls[0]).toBe(calls[1])
    expect(sleep).toHaveBeenCalledWith(1000)
  })

  it('throws SmsError with code and correlation id', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: { code: 'SENDER_NOT_APPROVED', message: 'bad sender', correlation_id: 'abc123' } }), { status: 422 }))
    const s = netbeopenSender('k12345678', { baseUrl: 'https://example.test', fetchImpl: fetchImpl as unknown as typeof fetch })
    await expect(s.send({ to: '0661234567', text: 'x' })).rejects.toMatchObject({ status: 422, code: 'SENDER_NOT_APPROVED' })
    await expect(s.send({ to: '0661234567', text: 'x' })).rejects.toBeInstanceOf(SmsError)
  })
})
