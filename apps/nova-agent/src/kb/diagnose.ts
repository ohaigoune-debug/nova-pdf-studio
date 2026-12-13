/**
 * أشجار التشخيص التقني (عامة، بلا بيانات شخصية). تُحدَّث لاحقًا من قاعدة المعرفة في اللوحة.
 * مبنية على ما في المنصة فعلًا: OTP عبر NetBeOpen، جهاز واحد لكل حساب، Bunny DRM، حجب جغرافي خارج الجزائر.
 */
export type LoginSymptom = 'NO_OTP' | 'WRONG_PASSWORD' | 'BLOCKED' | 'PHONE_TAKEN' | 'OTHER'
export type VideoSymptom = 'BLACK_SCREEN' | 'NOT_LOADING' | 'ONE_DEVICE' | 'GEO_BLOCK' | 'OTHER'

export function diagnoseLogin(symptom: LoginSymptom): { steps: string[]; escalate: boolean } {
  switch (symptom) {
    case 'NO_OTP':
      return { steps: ['تأكد أن الرقم مكتوب بصيغة 05/06/07 دون +213', 'انتظر دقيقتين قبل طلب رمز جديد', 'تحقق من أن الهاتف يستقبل رسائل SMS (رصيد، شبكة)', 'إن لم يصل بعد محاولتين نفتح لك تذكرة دعم'], escalate: false }
    case 'WRONG_PASSWORD':
      return { steps: ['استعمل «نسيت كلمة السر» في صفحة الدخول', 'يصلك رمز على هاتفك المسجّل لإنشاء كلمة سر جديدة', 'لا ترسل كلمة السر أو الرمز في هذه المحادثة أبدًا'], escalate: false }
    case 'BLOCKED':
      return { steps: ['الحساب الموقوف لا يُفتح إلا بقرار الإدارة', 'سأحوّل طلبك إلى الإدارة لمراجعته'], escalate: true }
    case 'PHONE_TAKEN':
      return { steps: ['كل رقم هاتف مرتبط بحساب واحد فقط', 'إن كان لديك حساب قديم ادخل به من «نسيت كلمة السر»', 'إن لم يكن الحساب لك سأحوّل الحالة للإدارة'], escalate: false }
    default:
      return { steps: ['صف لي ما يظهر على الشاشة بالضبط (أو أرسل صورة)', 'ما نوع جهازك ومتصفحك؟'], escalate: false }
  }
}

export function diagnoseVideo(platform: 'android' | 'ios' | 'web', symptom: VideoSymptom): { steps: string[]; escalate: boolean } {
  const browser = platform === 'ios' ? 'Safari محدّث' : platform === 'android' ? 'Chrome محدّث أو تطبيق مدرسة' : 'Chrome أو Edge أو Safari محدّث'
  switch (symptom) {
    case 'BLACK_SCREEN':
      return { steps: [`استعمل ${browser}`, 'أوقف تسجيل الشاشة وأي تطبيق التقاط شاشة (الحماية تمنع العرض أثناء التسجيل)', 'أغلق الصفحة وافتحها من جديد', 'أعد «اختبار التوافق» من صفحة الدورة'], escalate: false }
    case 'NOT_LOADING':
      return { steps: ['تحقق من الاتصال بالإنترنت (جرّب شبكة أخرى)', 'حدّث الصفحة', `استعمل ${browser}`, 'إن استمر المشكل نفتح تذكرة دعم بنوع جهازك'], escalate: false }
    case 'ONE_DEVICE':
      return { steps: ['المشاهدة مسموحة على جهاز واحد في نفس الوقت', 'اضغط «إغلاق الجلسات الأخرى» الذي يظهر فوق الفيديو', 'لا تشارك حسابك مع أحد'], escalate: false }
    case 'GEO_BLOCK':
      return { steps: ['فيديوهات الدورات تعمل من داخل الجزائر فقط', 'أوقف أي VPN أو بروكسي ثم أعد المحاولة'], escalate: false }
    default:
      return { steps: ['ما نوع جهازك ومتصفحك؟', 'ماذا يظهر بالضبط عند تشغيل الفيديو؟'], escalate: false }
  }
}
