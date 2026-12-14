/**
 * وضع المسودة للنموذج المحلي (قرار المدير، 13 ديسمبر):
 * النموذج المحلي لا يُرسل من تلقاء نفسه إلا ما له سند مؤكد:
 *   - التحية المجردة ⇒ قالب ثابت دون أي نموذج
 *   - سؤال بيع/أسعار أجاب عنه من أدوات المنصة، وكل رقم في رده يطابق سعرًا أعادته الأداة
 * كل ما عدا ذلك يُحفظ مسودة لا تُرسل، ويراجعها Claude (أو المدير).
 */
import type { IntentClass } from './settings.js'
import type { Turn } from './types.js'

export type LocalMode = 'draft' | 'auto'
export const DEFAULT_LOCAL_MODE: LocalMode = 'draft'

const norm = (t: string) =>
  t
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '')
    .replace(/[إأآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/[!?.،,؟\s]+/g, ' ')
    .trim()

const GREETINGS = ['السلام عليكم', 'السلام', 'سلام', 'سلام عليكم', 'السلام عليكم ورحمه الله', 'السلام عليكم ورحمه الله وبركاته', 'مرحبا', 'اهلا', 'صباح الخير', 'مساء الخير', 'bonjour', 'salam', 'slm', 'cc', 'bonsoir', 'salut', 'hello', 'hi']

/** تحية مجردة دون سؤال (لا تُعامل «السلام عليكم بكم الاشتراك» كتحية) */
/** مخاطبة تُحذف من آخر التحية: «سلام عليكم استاذ»، «السلام عليكم يا دكتور» */
const ADDRESS = new Set(['يا', 'استاذ', 'استاد', 'استاذي', 'استادي', 'الاستاذ', 'الاستاد', 'استاذنا', 'دكتور', 'الدكتور', 'دكتورنا', 'شيخ', 'خويا', 'اخي', 'prof', 'professeur', 'monsieur', 'mr', 'docteur'])

export function isPureGreeting(text: string): boolean {
  const words = norm(text).split(' ')
  while (words.length > 1 && ADDRESS.has(words[words.length - 1]!)) words.pop()
  while (words.length > 1 && ADDRESS.has(words[0]!)) words.shift()
  const t = words.join(' ')
  return t.length <= 45 && GREETINGS.includes(t)
}

export const GREETING_REPLY = 'وعليكم السلام ورحمة الله 🌷 أهلًا بك في منصة مدرسة. كيف نقدر نساعدك؟'

/** الأرقام التي تشبه الأسعار (≥ 100) في نص */
export function priceLikeNumbers(text: string): number[] {
  const western = text.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
  return (western.replace(/(\d)[\s.,](\d{3})\b/g, '$1$2').match(/\d{3,}/g) ?? []).map(Number).filter((n) => n >= 100)
}

/** كل الأرقام التي أعادتها أدوات المنصة في هذا الرد */
function toolNumbers(turns: Turn[]): Set<number> {
  const out = new Set<number>()
  for (const t of turns) if (t.role === 'tool' && !t.isError) for (const n of t.result.match(/\d{3,}/g) ?? []) out.add(Number(n))
  return out
}

const NEGATIVE = /(لا توجد|لا يوجد|غير متاح|غير متوفر|لا تتوفر|عذرا|للاسف|ماكانش|ما كاينش|pas disponible|aucun)/

export type LocalVerdict = { send: true; why: string } | { send: false; why: string }

export function judgeLocalReply(p: { mode: LocalMode; intent: IntentClass; text: string; turns: Turn[] }): LocalVerdict {
  if (p.mode === 'auto') return { send: true, why: 'الوضع التلقائي' }
  const usedTools = p.turns.some((t) => t.role === 'tool' && !t.isError)
  if (p.intent !== 'sales') return { send: false, why: 'ليس سؤال أسعار/دورات: مسودة للمراجعة' }
  if (!usedTools) return { send: false, why: 'لم يستعمل أدوات المنصة: مسودة للمراجعة' }
  const known = toolNumbers(p.turns)
  const nums = priceLikeNumbers(p.text)
  const unknown = nums.filter((n) => !known.has(n))
  if (unknown.length) return { send: false, why: `أرقام لا تطابق المنصة (${unknown.join('، ')}): مسودة للمراجعة` }
  // لا يُرسل آليًّا إلا رد فيه سعر واحد على الأقل مأخوذ من المنصة؛ النفي («لا توجد دورات») أو الرد بلا سعر ⇒ مسودة
  if (!nums.some((n) => known.has(n))) return { send: false, why: 'لا سعر من المنصة في الرد: مسودة للمراجعة' }
  if (NEGATIVE.test(norm(p.text))) return { send: false, why: 'نفي/اعتذار: مسودة للمراجعة' }
  return { send: true, why: 'أسعار من المنصة ومطابقة' }
}
