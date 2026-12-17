/**
 * قاعدة المعرفة: أسئلة متكررة معتمدة + مستندات (سياسات، أدلة).
 * البحث هنا معجمي مطبَّع للعربية (بلا تشكيل، توحيد الألف والياء والتاء المربوطة، حذف أدوات شائعة)
 * ويكفي لطبقة «سؤال متكرر ⇒ جواب معتمد» دون أي محرك. البحث الدلالي (تضمينات) يُضاف حين يتوفر
 * نموذج تضمين محلي، دون تغيير هذه الواجهة.
 *
 * الأسعار وحالة الاشتراك والطلبات لا تُجاب من هنا أبدًا (الموجّه يفرض المصدر الحي).
 */
import type { Db } from '../db/index.js'

const STOP = new Set(['في', 'من', 'على', 'الى', 'عن', 'ما', 'ماذا', 'هل', 'و', 'او', 'ثم', 'يا', 'هذا', 'هذه', 'ذلك', 'تلك', 'هو', 'هي', 'انا', 'انت', 'راني', 'راه', 'واش', 'كاين', 'تاع', 'تاعي', 'نتاع', 'برك', 'غير', 'شي', 'le', 'la', 'les', 'de', 'des', 'du', 'un', 'une', 'et', 'est', 'je', 'tu', 'il', 'pour', 'the', 'a', 'is', 'svp', 'stp', 'salam', 'سلام', 'السلام', 'عليكم', 'استاذ', 'الاستاذ', 'من', 'فضلك', 'لو', 'سمحت'])

export function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[ً-ْٰـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function tokens(s: string): string[] {
  return normalize(s)
    .split(' ')
    .map((w) => (w.length > 4 && w.startsWith('ال') ? w.slice(2) : w)) // «الدورة» = «دورة»
    .filter((w) => w.length > 1 && !STOP.has(w))
}

/** تشابه رمزي متوازن: نسبة التطابق بالنسبة للأطول، مع مكافأة طفيفة للتطابق الكامل */
export function similarity(a: string, b: string): number {
  const ta = new Set(tokens(a))
  const tb = new Set(tokens(b))
  if (!ta.size || !tb.size) return 0
  let inter = 0
  for (const t of ta) if (tb.has(t)) inter++
  return inter / Math.max(ta.size, tb.size)
}

/** تغطية: كل كلمات الصيغة المعتمدة (كلمتان فأكثر) موجودة في سؤال التلميذ، مهما زاد عليها (تحية، تفاصيل) */
export function coverage(question: string, variant: string): number {
  const tv = new Set(tokens(variant))
  if (tv.size < 2) return 0
  const tq = new Set(tokens(question))
  let inter = 0
  for (const t of tv) if (tq.has(t)) inter++
  // سؤال طويل جدًّا فيه الصيغة عرضًا لا يُعدّ تطابقًا تامًّا
  const dilution = Math.min(1, (tv.size * 3) / Math.max(tq.size, 1))
  return (inter / tv.size) * dilution
}

export function keywordHit(question: string, keyword: string): number {
  const k = tokens(keyword)[0]
  if (!k) return 0
  const tq = tokens(question)
  const bare = (t: string) => t.replace(/^(وال|فال|بال|لل|ال|و|ف|ب|ل)(?=...)/, '')
  return tq.length <= 12 && tq.some((t) => [t, bare(t)].some((x) => x === k || (k.length >= 3 && x.startsWith(k)))) ? 0.9 : 0
}

export interface KbHit {
  documentId: string
  title: string
  answer: string
  score: number
}

/** أفضل جواب معتمد لسؤال المستخدم */
export async function searchFaq(db: Db, question: string): Promise<KbHit | null> {
  const rows = (await db.query<{ id: string; title: string; questions: string | null; answer: string | null }>(`SELECT id, title, questions, answer FROM kb_documents WHERE kind='faq' AND status='approved' AND answer IS NOT NULL`)).rows
  let best: KbHit | null = null
  let bestSpec = 0
  for (const r of rows) {
    const variants = [r.title, ...(r.questions ?? '').split('\n')].map((x) => x.trim()).filter(Boolean)
    for (const v of variants) {
      // «*كلمة»: كلمة مفتاحية وحدها تكفي (zoom، زووم…) في رسالة قصيرة
      const score = v.startsWith('*') ? keywordHit(question, v.slice(1)) : Math.max(similarity(question, v), coverage(question, v))
      // عند التساوي تفوز الصيغة الأدق (كلمات أكثر): «الدروس مسجلة ولا مباشرة» ≠ «الدروس مسجلة»
      const spec = v.startsWith('*') ? 1 : new Set(tokens(v)).size
      if (!best || score > best.score || (score > 0 && score === best.score && spec > bestSpec)) {
        best = { documentId: r.id, title: r.title, answer: r.answer!, score }
        bestSpec = spec
      }
    }
  }
  return best
}

/** مقاطع من المستندات (سياسات، أدلة) لسياق المحرك — ليست جوابًا مباشرًا */
export async function searchChunks(db: Db, question: string, limit = 3): Promise<{ title: string; text: string; score: number }[]> {
  const q = tokens(question)
  if (!q.length) return []
  const rows = (await db.query<{ title: string; text: string; norm: string }>(`SELECT d.title, c.text, c.norm FROM kb_chunks c JOIN kb_documents d ON d.id=c.document_id WHERE d.status='approved' AND d.kind <> 'faq'`)).rows
  return rows
    .map((r) => {
      const set = new Set(r.norm.split(' '))
      const hit = q.filter((t) => set.has(t)).length
      return { title: r.title, text: r.text, score: hit / q.length }
    })
    .filter((x) => x.score > 0.3)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
}

export function chunkText(body: string, max = 900): string[] {
  const paras = body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
  const out: string[] = []
  let cur = ''
  for (const p of paras) {
    if ((cur + '\n\n' + p).length > max && cur) {
      out.push(cur)
      cur = p
    } else cur = cur ? `${cur}\n\n${p}` : p
  }
  if (cur) out.push(cur)
  return out.flatMap((c) => (c.length <= max * 1.5 ? [c] : c.match(new RegExp(`[\\s\\S]{1,${max}}`, 'g')) ?? []))
}

export interface KbInput {
  kind: 'faq' | 'policy' | 'guide' | 'lesson' | 'url' | 'file'
  title: string
  questions?: string
  answer?: string
  body?: string
  status?: 'draft' | 'approved'
  sourceName?: string
}

export async function addDocument(db: Db, input: KbInput, actor: string): Promise<string> {
  const r = await db.query<{ id: string }>(
    `INSERT INTO kb_documents (kind, title, questions, answer, status, source_name, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [input.kind, input.title.slice(0, 300), input.questions ?? null, input.answer ?? null, input.status ?? 'draft', input.sourceName ?? null, actor]
  )
  const id = r.rows[0]!.id
  const text = input.kind === 'faq' ? `${input.questions ?? input.title}\n\n${input.answer ?? ''}` : input.body ?? ''
  for (const [i, c] of chunkText(text).entries()) await db.query(`INSERT INTO kb_chunks (document_id, ordinal, text, norm) VALUES ($1,$2,$3,$4)`, [id, i, c, tokens(c).join(' ')])
  return id
}
