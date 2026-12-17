/**
 * قاعدة المعرفة الفعلية (kb/faq-seed.json) كما تُستورد في الإنتاج: أين تقع صيغ التلاميذ الحقيقية؟
 * كل حالة: الرسالة ⇒ عنوان السؤال المعتمد الذي يجب أن يُجاب به (وأن تمر الرسالة إلى قاعدة المعرفة لا إلى الأسعار).
 */
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { isPriceQuestion } from '../src/ai/prices.js'
import { createDb, type Db } from '../src/db/index.js'
import { addDocument, searchFaq } from '../src/kb/index.js'
import { detectSignals } from '../src/policy/intent.js'
import { decideTier } from '../src/router/router.js'
import { classifyIntent } from '../src/worker.js'

type Item = { title: string; questions: string[]; answer: string }
const seed = JSON.parse(readFileSync(new URL('../kb/faq-seed.json', import.meta.url), 'utf8')) as Item[]
let db: Db

beforeAll(async () => {
  db = await createDb('pglite://memory')
  for (const it of seed) await addDocument(db, { kind: 'faq', title: it.title, questions: it.questions.join('\n'), answer: it.answer, status: 'approved' }, 'test')
})

/** المسار نفسه الذي يسلكه العامل قبل أي محرك */
async function route(text: string) {
  if (isPriceQuestion(text)) return { tier: 'price', title: null as string | null }
  const hit = await searchFaq(db, text)
  const tier = decideTier({ signals: detectSignals(text), kbConfidence: hit?.score ?? 0, kbMinConfidence: 0.82, intent: classifyIntent(text) })
  return { tier: tier.tier, title: tier.tier === 'kb' ? hit!.title : null }
}

const LIVE_REC = 'هل الدورة مباشرة أم مسجّلة؟'

describe('الحصص المباشرة والمسجّلة (قرار المالك 17 ديسمبر)', () => {
  it('الجواب بأرقام المالك كما هي، بلا أسعار ولا روابط', () => {
    const it = seed.find((x) => x.title === LIVE_REC)!
    expect(it).toBeTruthy()
    for (const s of ['10 حصص مباشرة و10 حصص مسجّلة', '8 حصص مباشرة و6 حصص مسجّلة', '18 حصة مباشرة و18 حصة مسجّلة', 'الفصل الأول']) expect(it.answer).toContain(s)
    expect(it.answer).not.toMatch(/https?:|\/register|\?next=|دج|\bDA\b/i)
  })
  it.each([
    'سلام استاذ الدورة على المباشر و لا حصص مسجلة',
    'الدورة على المباشر ولا مسجلة؟',
    'واش الحصص لايف؟',
    'الحصص لايف ولا مسجلين',
    'الدروس مسجلة ولا مباشرة؟',
    'الدورة مباشرة أم مسجلة؟',
    'هل الدورة مباشرة او مسجلة',
    'كم حصة في الدورة؟',
    'شحال من حصة في الدورة',
    'قداش من حصة',
    'كم عدد الحصص المباشرة',
    'الاشتراك السنوي فيه لايف؟',
    'c’est en direct ou enregistré ?',
    'les cours sont en live ou enregistrés',
    'combien de séances ?'
  ])('«%s» ⇒ جواب الحصص المباشرة والمسجّلة', async (q) => {
    expect(await route(q)).toEqual({ tier: 'kb', title: LIVE_REC })
  })
  it.each([
    ['متى الحصة المباشرة', 'الحصص المباشرة'],
    ['وقتاش اللايف', 'الحصص المباشرة'],
    ['رابط الزووم', 'الحصص المباشرة'],
    ['نقدر نعاود الدرس', 'الدروس المسجلة'],
    ['نحب الفصل الاول برك', 'الفصل الأول'],
    ['كيف نسجل', 'كيف أسجّل في المنصة؟'],
    ['نخلص في ccp', 'الدفع عبر CCP أو بدون بطاقة']
  ])('لا يتغير ما كان يعمل: «%s» ⇒ «%s»', async (q, title) => {
    expect(await route(q)).toEqual({ tier: 'kb', title })
  })
  it('السعر يبقى من المصدر الحي', async () => {
    for (const q of ['شحال سعر الدورة؟', 'شحال الاشتراك السنوي', 'بكم الدورة المباشرة؟', 'combien coûte le cours']) expect((await route(q)).tier).toBe('price')
  })
})
