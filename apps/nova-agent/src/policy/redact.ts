/**
 * تنقية النصوص قبل السجلات وقبل أي رد عام: لا كلمات سر، لا رموز OTP، لا بطاقات، لا هواتف كاملة.
 */

const CARD = /\b(?:\d[ -]?){13,19}\b/g
const DZ_PHONE = /(?:\+?213|0)\s*([567])(?:[\s.-]*\d){8}/g
const OTP_CONTEXT = /((?:otp|code|كود|رمز|الرمز|الكود)\D{0,12})(\d{4,8})/gi
const PASSWORD = /((?:password|mot\s*de\s*passe|mdp|كلمه\s*السر|كلمة\s*السر|كلمة\s*المرور|الباسوورد|motdepasse)\s*[:=]?\s*)(\S+)/gi
const EMAIL = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*(@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g

function luhn(digits: string): boolean {
  let sum = 0
  let alt = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48
    if (alt) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
    alt = !alt
  }
  return sum % 10 === 0
}

export function maskPhone(phone: string): string {
  const d = phone.replace(/\D/g, '').replace(/^213/, '0')
  const local = d.startsWith('0') ? d : `0${d}`
  if (local.length !== 10) return '••••'
  return `${local.slice(0, 2)}${'•'.repeat(5)}${local.slice(7)}`
}

export function redact(text: string): string {
  return text
    .replace(PASSWORD, '$1[محجوب]')
    .replace(OTP_CONTEXT, '$1[محجوب]')
    .replace(CARD, (m) => (luhn(m.replace(/\D/g, '')) ? '[بطاقة محجوبة]' : m))
    .replace(DZ_PHONE, (m) => maskPhone(m))
    .replace(EMAIL, '$1•••$2')
}

/** هل يحوي النص معطيات لا يجوز نشرها في تعليق عام؟ */
export function hasPersonalData(text: string): boolean {
  return redact(text) !== text
}
