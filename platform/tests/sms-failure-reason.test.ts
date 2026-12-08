import { describe, expect, it } from 'vitest'
import { AppError } from '@/server/lib/errors'
import { describeSmsFailure, SmsError } from '@/server/lib/sms'

describe('سبب فشل الرسائل للمشرف', () => {
  it('401 يُفسَّر بتوكن مرفوض، 403 بعنوان IP، ولا يتسرّب أي توكن', () => {
    expect(describeSmsFailure(new SmsError('NetBeOpen 401 UNAUTHORIZED: Jeton API invalide.', 401, 'UNAUTHORIZED'))).toContain('التوكن')
    expect(describeSmsFailure(new SmsError('x', 403))).toContain('IP')
    expect(describeSmsFailure(new SmsError('NetBeOpen unreachable: boom', 502))).toContain('الوصول')
    expect(describeSmsFailure(new SmsError('Bearer spp_SECRET', 500))).not.toContain('spp_SECRET')
    expect(describeSmsFailure(new Error('x'))).toContain('غير متوقع')
  })
  it('AppError يحمل adminMessage دون أن يغيّر رمز الخطأ العام', () => {
    const e = new AppError('SMS_SEND_FAILED', { adminMessage: 'سبب' })
    expect(e.code).toBe('SMS_SEND_FAILED')
    expect(e.details?.adminMessage).toBe('سبب')
  })
})
