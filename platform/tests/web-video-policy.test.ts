import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { DatabaseHandle } from '@/server/db/connect'
import { isWebKitOnlyBrowser } from '@/lib/web-video-policy'
import { makeAdmin, setupDb } from './helpers'

vi.mock('next/headers', () => ({ headers: async () => new Headers() }))

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1'
const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
const WIN_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36'
const FIREFOX_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:130.0) Gecko/20100101 Firefox/130.0'

describe('WebKit browser detection', () => {
  it('blocks iPhone/iPad browsers and Safari on macOS', () => {
    expect(isWebKitOnlyBrowser(IPHONE_SAFARI)).toBe(true)
    expect(isWebKitOnlyBrowser(IPHONE_CHROME)).toBe(true)
    expect(isWebKitOnlyBrowser(MAC_SAFARI)).toBe(true)
  })
  it('leaves Widevine browsers alone', () => {
    for (const ua of [MAC_CHROME, WIN_CHROME, ANDROID, FIREFOX_MAC, '', null, undefined]) expect(isWebKitOnlyBrowser(ua)).toBe(false)
  })
})

describe('server-side block', () => {
  let h: DatabaseHandle
  beforeAll(async () => { h = await setupDb() })
  afterAll(async () => { await h.close() })

  it('is on by default, refuses iPhone Safari, lets Chrome and the apps through', async () => {
    const { webkitVideoBlocked } = await import('@/server/services/web-video-policy.service')
    const req = (ua: string, extra: Record<string, string> = {}) => new Headers({ 'user-agent': ua, ...extra })
    expect(await webkitVideoBlocked(h.db, req(IPHONE_SAFARI))).toBe(true)
    expect(await webkitVideoBlocked(h.db, req(MAC_SAFARI))).toBe(true)
    expect(await webkitVideoBlocked(h.db, req(WIN_CHROME))).toBe(false)
    expect(await webkitVideoBlocked(h.db, req(IPHONE_SAFARI, { 'x-madrasa-ios-presentation': 'study-only' }))).toBe(false)
    expect(await webkitVideoBlocked(h.db, req(IPHONE_SAFARI, { 'x-madrasa-app': '1' }))).toBe(false)
  })

  it('the admin can lift and restore it; others cannot', async () => {
    const { webkitVideoBlocked, setWebkitVideoBlock } = await import('@/server/services/web-video-policy.service')
    const admin = await makeAdmin(h.db)
    await setWebkitVideoBlock(h.db, admin, false)
    expect(await webkitVideoBlocked(h.db, new Headers({ 'user-agent': IPHONE_SAFARI }))).toBe(false)
    await setWebkitVideoBlock(h.db, admin, true)
    expect(await webkitVideoBlocked(h.db, new Headers({ 'user-agent': IPHONE_SAFARI }))).toBe(true)
    await expect(setWebkitVideoBlock(h.db, { ...admin, role: 'STUDENT' } as typeof admin, false)).rejects.toThrow()
  })
})
