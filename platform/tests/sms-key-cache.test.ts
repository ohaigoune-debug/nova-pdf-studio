import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DatabaseHandle } from '@/server/db/connect'
import { appSettings } from '@/server/db/schema'
import { getSmsSender, saveSmsKey, setSmsSenderForTests, SMS_SETTINGS_KEY } from '@/server/lib/sms'
import { setupDb } from './helpers'

/**
 * التطبيق عدة عمليات (WEB_CONCURRENCY): حفظ مفتاح جديد يمرّ بعملية واحدة. كانت البقية تحتفظ بالمرسِل القديم
 * فترسل بالتوكن الملغى (401) حتى إعادة التشغيل. نحاكي «عملية أخرى» بتغيير الصف في القاعدة دون المرور بـ saveSmsKey.
 */
describe('مفتاح الرسائل يتبع الإعداد المحفوظ في كل العمليات', () => {
  let h: DatabaseHandle
  const prev = process.env.SMS_PROVIDER
  beforeAll(async () => {
    process.env.SMS_PROVIDER = 'netbeopen'
    setSmsSenderForTests(null)
    h = await setupDb()
  })
  afterAll(async () => {
    process.env.SMS_PROVIDER = prev
    setSmsSenderForTests(null)
    await h.close()
  })

  it('يُعاد بناء المرسِل حين يتغيّر المفتاح المحفوظ، ولو حفظته عملية أخرى', async () => {
    await saveSmsKey(h.db, 'netbeopen-token-AAAA1111')
    const first = await getSmsSender(h.db)
    expect(first.name).toBe('netbeopen')
    expect(await getSmsSender(h.db)).toBe(first) // الإعداد لم يتغيّر: المرسِل نفسه من الذاكرة

    // «عملية أخرى» تحفظ توكنًا جديدًا: نكتب الصف مباشرة، فلا يُمسح cached في هذه العملية
    const [row] = await h.db.select().from(appSettings)
    const otherProcess = { ...(row!.value as Record<string, unknown>), hint: 'BBBB', updatedAt: new Date(Date.now() + 1000).toISOString() }
    await h.db.update(appSettings).set({ value: otherProcess })
    expect(row!.key).toBe(SMS_SETTINGS_KEY)

    const second = await getSmsSender(h.db)
    expect(second).not.toBe(first)
    expect(await getSmsSender(h.db)).toBe(second)
  })
})
