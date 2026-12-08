import { describe, expect, it } from 'vitest'
import { describeUa, uaHashOf } from '@/server/services/device-compat.service'

describe('فحص توافق الجهاز', () => {
  it('بصمة المتصفح ثابتة لنفس User-Agent ومختلفة لغيره', () => {
    const a = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1'
    expect(uaHashOf(a)).toBe(uaHashOf(`  ${a}  `))
    expect(uaHashOf(a)).not.toBe(uaHashOf('Mozilla/5.0 (Linux; Android 8.1.0) Chrome/90.0 Mobile Safari/537.36'))
  })
  it('وصف مقروء للجهاز', () => {
    expect(describeUa('Mozilla/5.0 (Linux; Android 8.1.0; SM-J530F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/90.0.4430.91 Mobile Safari/537.36')).toBe('Android 8.1.0 · Chrome 90')
    expect(describeUa('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1')).toBe('iOS · Safari 17.4')
    expect(describeUa('Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0')).toBe('Linux · Firefox 130')
  })
})
