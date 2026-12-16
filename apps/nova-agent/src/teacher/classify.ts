/**
 * تصنيف أولي للتعليقات قبل أن تصل إلى Claude:
 *  - «ليس سؤالًا» واضح (شكر، دعاء، تحية، رموز تعبيرية…) ⇒ يُتجاهل دون رد.
 *  - سؤال واضح أو ملتبس ⇒ يمرّ إلى Claude الذي يملك أن يحكم بأنه ليس سؤالًا علميًا (flag_question NOT_A_QUESTION).
 * الخطأ في الاتجاه الآمن: الملتبس يُمرَّر ولا يُحذف.
 */

/** توحيد الكتابة العربية للمقارنة: حذف التشكيل والتطويل وتوحيد الألف والياء والتاء المربوطة */
export function normalizeAr(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[ً-ٰٟۖ-ۭ]/g, '')
    .replace(/ـ/g, '')
    .replace(/[إأآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s?؟]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** بصمة نصية لاكتشاف التكرار (التعليق نفسه من التلميذ نفسه تحت الحصة نفسها) */
export function fingerprint(s: string): string {
  return normalizeAr(s)
    .replace(/[?؟]/g, '')
    .replace(/(^|\s)و\s+/g, '$1و') // «و الاستعارة» = «والاستعارة»
    .replace(/(.)\1{2,}/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
}

/** كلمات الاستفهام القصيرة الملتبسة («ما» النافية، «ما شاء الله»، «لم»…) لا تُعدّ قرينة وحدها: تبقى «ملتبسة» ويحكم Claude */
const QUESTION_HINTS = [
  'ماذا', 'لماذا', 'كيف', 'متي', 'اين', 'هل', 'من هو', 'من هي', 'ما هو', 'ما هي', 'ما الفرق', 'ما معني',
  'علاش', 'كيفاش', 'واش', 'وشنو', 'شنو', 'وين', 'قداش', 'بلاك', 'نحب نفهم', 'مافهمتش', 'ما فهمتش', 'مفهمتش', 'لم افهم', 'ما فهمت',
  'اشرح', 'شرح', 'اعرب', 'اعراب', 'الفرق', 'معني', 'ممكن', 'يرجي', 'اريد', 'نريد', 'حل', 'صحح', 'تصحيح', 'هل يمكن', 'سؤال', 'استفسار',
  'pourquoi', 'comment', 'quoi', 'quel', 'quelle', 'expliquer', 'difference'
]
const NON_QUESTION_PATTERNS = [
  /^(شكرا|شكر|مشكور|بارك الله|جزاك الله|جزاكم الله|الله يبارك|تبارك الله|ربي يحفظك|ربي يبارك|ربي يجازيك|الله يحفظك|يعطيك الصحه|صحيت|ساهل الله|بالتوفيق|ماشاء الله|ما شاء الله|السلام عليكم|سلام|صباح الخير|مساء الخير|merci|bravo|top|ممتاز|رائع|جميل|احسنت|فهمت|واضح|تمام|ok|اوكي|اوك)(?=\s|$)/,
  /^(امين|الحمد لله)(?=\s|$)/
]

export type Classification = 'question' | 'not_question' | 'uncertain'

export function classify(body: string): Classification {
  const raw = body.trim()
  if (!/\p{L}/u.test(raw)) return 'not_question' // رموز تعبيرية أو أرقام فقط
  const n = normalizeAr(raw)
  if (n.length < 3) return 'not_question'
  const hasMark = /[?؟]/.test(raw)
  const words = ` ${n.replace(/[?؟]/g, ' ')} `
  const has = (h: string) => words.includes(` ${h} `)
  if (hasMark || QUESTION_HINTS.some(has)) return 'question'
  if (NON_QUESTION_PATTERNS.some((p) => p.test(n)) && n.split(' ').length <= 12) return 'not_question'
  return 'uncertain'
}
