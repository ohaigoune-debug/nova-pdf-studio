/**
 * رد الأسعار دون أي نموذج (14 ديسمبر): سؤال السعر يُجاب فورًا من الكتالوج الحي للمنصة بقالب ثابت.
 * لا هلوسة ممكنة: كل رقم وكل رابط يأتي من أدوات المنصة. النموذج المحلي بطيء على خادم بلا بطاقة رسومية،
 * وسؤال السعر هو أكثر الأسئلة تكرارًا، فلا ينتظر.
 */
import type { CallContext } from '../policy/authorize.js'
import type { ToolBackend } from '../mcp/executor.js'

const norm = (t: string) =>
  t
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '')
    .replace(/[إأآ]/g, 'ا')
    .replace(/ة/g, 'ه')

const PRICE_RE = /(بكم|بشحال|شحال|قداش|سعر|ثمن|اسعار|الاسعار|تمن|prix|combien|tarif|price)/
/** «شحال من حصة؟» / «combien de séances» سؤال عن العدد لا عن السعر (17 ديسمبر) — إلا إن ذُكر السعر صراحة */
const COUNT_RE = /(^|\s)(شحال|قداش|كم|combien)\s+(من\s+|de\s+|d['’]\s*)?(ال)?(حصه|حصص|درس|دروس|seances?|séances?|lives?|لايف)/
const EXPLICIT_PRICE_RE = /(سعر|ثمن|اسعار|تمن|prix|tarif|price|دج|دينار|\bda\b)/
export const isPriceQuestion = (text: string) => {
  const t = norm(text)
  return PRICE_RE.test(t) && !(COUNT_RE.test(t) && !EXPLICIT_PRICE_RE.test(t))
}

export type StreamGroup = 'sci' | 'lit'
export function streamOf(text: string): StreamGroup | null {
  const t = norm(text)
  if (/(علوم|تجريبي|رياضي|تقني|تسيير|اقتصاد|علمي|sciences|math)/.test(t)) return 'sci'
  if (/(اداب|ادبي|فلسف|لغات|اجنبي|lettres|langues)/.test(t)) return 'lit'
  return null
}

const SCI_STREAMS = ['علوم تجريبية', 'رياضيات', 'تقني رياضي', 'تسيير واقتصاد']
const LIT_STREAMS = ['آداب وفلسفة', 'لغات أجنبية']

type Offer = { productId: string; label: string; amountDzd: number; includesBook: boolean }
type Course = { slug: string; title: string; streams: string[] }

/** قرار المالك (16 ديسمبر 2026): لا روابط دورات في الرد (لا تعمل أحيانًا) — خطوات التسجيل فقط */
export const ENROLL_STEPS = 'للاشتراك: سجّل في منصة مدرسة madrasadz.com (من Chrome أو Safari، لا من داخل فيسبوك)، ثم بعد التسجيل ادخل إلى قسم «الكتب والدورات» واختر دورتك.'
const fmt = (n: number) => `${n} دج`

/** يبني الرد من الكتالوج الحي؛ null إن تعذّر (المنصة غير متاحة) ⇒ يكمل المسار العادي */
export async function priceReply(backend: ToolBackend, ctx: CallContext, group: StreamGroup | null): Promise<string | null> {
  const meta = { studentId: null, ctx }
  const [o, c] = await Promise.all([backend.call('get_current_offers', {}, meta), backend.call('list_available_courses', {}, meta)]).catch(() => [null, null])
  const offers = ((o as { offers?: Offer[] } | null)?.offers ?? []).filter((x) => x.amountDzd > 0)
  const courses = (c as { courses?: Course[] } | null)?.courses ?? []
  if (!offers.length || !courses.length) return null

  const want = group === 'sci' ? SCI_STREAMS : group === 'lit' ? LIT_STREAMS : null
  const chosen = courses.filter((k) => k.streams.length && (!want || k.streams.some((s) => want.includes(s))))
  if (!chosen.length) return null

  // دون شعبة: دورتا العلمي والأدبي بالاسم نفسه والأسعار نفسها تُعرضان مرة واحدة
  const sig = (k: Course) => offers.filter((x) => x.productId.startsWith(`${k.slug}:`)).map((x) => `${x.includesBook}:${x.amountDzd}`).sort().join('|')
  const baseTitle = (t: string) => t.replace(/\s*\([^)]*\)\s*$/, '')
  const shown: Course[] = []
  for (const k of chosen) {
    const twin = !want && shown.find((x) => baseTitle(x.title) === baseTitle(k.title) && sig(x) === sig(k))
    if (twin) twin.title = baseTitle(twin.title)
    else shown.push({ ...k })
  }

  const blocks = shown.map((k) => {
    const mine = offers.filter((x) => x.productId.startsWith(`${k.slug}:`))
    const book = mine.find((x) => x.includesBook)
    const plain = mine.filter((x) => !x.includesBook).map((x) => x.amountDzd)
    const lines = [`📚 ${k.title}`]
    if (book) lines.push(`• مع الكتاب: ${fmt(book.amountDzd)}`)
    if (plain.length) lines.push(`• ${book ? 'النسخة الرقمية' : 'السعر'}: ${fmt(Math.min(...plain))}`)
    return mine.length ? lines.join('\n') : null
  }).filter(Boolean)
  if (!blocks.length) return null

  const head = 'أهلًا بك 🌷 هذه أسعار دوراتنا على منصة مدرسة:'
  const tail = want
    ? `👈 ${ENROLL_STEPS}\nوإن احتجت مساعدة اكتب لنا هنا.`
    : 'ما هي شعبتك؟ (علوم تجريبية، رياضيات، تقني رياضي، تسيير واقتصاد، آداب وفلسفة، لغات أجنبية) نخبرك بدورتك المناسبة.'
  return `${head}\n\n${blocks.join('\n\n')}\n\n${tail}`
}
