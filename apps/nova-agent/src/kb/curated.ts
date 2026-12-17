/**
 * قاعدة المعرفة المعتمدة (17 ديسمبر 2026، قرار المالك): أسئلة وأجوبة يعتمدها المالك بالموضوع،
 * منفصلة عن مطابقة الرد الآلي القديمة (kb_documents kind='faq'). يقرؤها Claude عبر MCP ويجيب منها وحدها،
 * وما ليس فيها يُحوَّل للمدير. لا رد آلي يُبنى عليها.
 *
 * kind='answer' جواب يُرسل للتلميذ (يُكيَّف بلغته دون إضافة معلومة)، kind='rule' قاعدة داخلية لـ Claude لا تُرسل.
 */
import type { Db } from '../db/index.js'
import { coverage, similarity, tokens } from './index.js'

export interface CuratedInput {
  slug: string
  topic: string
  title: string
  kind?: 'answer' | 'rule'
  questions?: string[]
  answer: string
  notes?: string | null
}

export interface CuratedEntry {
  slug: string
  topic: string
  title: string
  kind: 'answer' | 'rule'
  questions: string[]
  answer: string
  notes: string | null
  updatedAt: string
}

/** أسعار مكتوبة في جواب (≥ 3 أرقام + دج/DA): الأسعار من أدوات الأسعار الحية وحدها */
const PRICE_RE = /\d{3,}\s*(دج|da\b|dzd|دينار)/i
/** روابط: لا روابط للدورات أو الدفع — ذكر النطاق madrasadz.com وحده مسموح */
const LINK_RE = /(https?:\/\/|www\.)/i
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,60}$/

export class CuratedError extends Error {}

export function validateCurated(e: CuratedInput): void {
  if (!SLUG_RE.test(e.slug ?? '')) throw new CuratedError(`BAD_SLUG:${e.slug}`)
  if (!e.topic?.trim() || !e.title?.trim() || !e.answer?.trim()) throw new CuratedError(`MISSING_FIELDS:${e.slug}`)
  if (PRICE_RE.test(e.answer)) throw new CuratedError(`PRICE_IN_ANSWER:${e.slug}`)
  if (LINK_RE.test(e.answer)) throw new CuratedError(`LINK_IN_ANSWER:${e.slug}`)
  if (e.answer.length > 2000) throw new CuratedError(`ANSWER_TOO_LONG:${e.slug}`)
}

type Row = { slug: string; topic: string; title: string; kind: 'answer' | 'rule'; questions: unknown; answer: string; notes: string | null; updated_at: Date }

const toEntry = (r: Row): CuratedEntry => ({
  slug: r.slug,
  topic: r.topic,
  title: r.title,
  kind: r.kind,
  questions: Array.isArray(r.questions) ? (r.questions as string[]) : typeof r.questions === 'string' ? (JSON.parse(r.questions) as string[]) : [],
  answer: r.answer,
  notes: r.notes,
  updatedAt: (r.updated_at instanceof Date ? r.updated_at : new Date(String(r.updated_at))).toISOString()
})

export async function listCurated(db: Db, opts: { topic?: string; includeArchived?: boolean } = {}): Promise<CuratedEntry[]> {
  const rows = (
    await db.query<Row>(
      `SELECT slug, topic, title, kind, questions, answer, notes, updated_at FROM kb_entries
       WHERE ($1::boolean OR status='approved') AND ($2::text IS NULL OR topic=$2) ORDER BY topic, slug`,
      [opts.includeArchived ?? false, opts.topic ?? null]
    )
  ).rows
  return rows.map(toEntry)
}

/** أقرب المداخل لنص التلميذ (معجمي مطبَّع، مثل searchFaq) — للعرض على Claude لا للرد الآلي */
export function rankCurated(entries: CuratedEntry[], text: string, limit = 3, min = 0.25): (CuratedEntry & { score: number })[] {
  if (!tokens(text).length) return []
  return entries
    .map((e) => {
      const variants = [e.title, ...e.questions]
      const score = Math.max(0, ...variants.map((v) => Math.max(similarity(text, v), coverage(text, v))))
      return { ...e, score: Math.round(score * 100) / 100 }
    })
    .filter((e) => e.score >= min)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
}

export async function searchCurated(db: Db, text: string, limit = 3): Promise<(CuratedEntry & { score: number })[]> {
  return rankCurated(await listCurated(db), text, limit)
}

/** إضافة أو تحديث (بالمعرّف slug). يعيد ما أُنشئ وما حُدّث. */
export async function upsertCurated(db: Db, entries: CuratedInput[], actor: string): Promise<{ created: number; updated: number }> {
  for (const e of entries) validateCurated(e)
  let created = 0
  let updated = 0
  for (const e of entries) {
    const r = await db.query<{ inserted: boolean }>(
      `INSERT INTO kb_entries (slug, topic, title, kind, questions, answer, notes, status, updated_by)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,'approved',$8)
       ON CONFLICT (slug) DO UPDATE SET topic=EXCLUDED.topic, title=EXCLUDED.title, kind=EXCLUDED.kind, questions=EXCLUDED.questions,
         answer=EXCLUDED.answer, notes=EXCLUDED.notes, status='approved', updated_by=EXCLUDED.updated_by, updated_at=now()
       RETURNING (xmax = 0) AS inserted`,
      [e.slug, e.topic.trim(), e.title.trim(), e.kind ?? 'answer', JSON.stringify(e.questions ?? []), e.answer.trim(), e.notes?.trim() || null, actor]
    )
    if (r.rows[0]?.inserted) created++
    else updated++
  }
  return { created, updated }
}

export async function archiveCurated(db: Db, slug: string, actor: string): Promise<boolean> {
  const r = await db.query<{ slug: string }>(`UPDATE kb_entries SET status='archived', updated_by=$2, updated_at=now() WHERE slug=$1 AND status='approved' RETURNING slug`, [slug, actor])
  return r.rows.length > 0
}

/** زرع البذرة عند الإقلاع: يضيف ما ليس موجودًا فقط، فلا يمسّ تعديلات المالك أو المداخل المؤرشفة */
export async function seedCurated(db: Db, seed: CuratedInput[]): Promise<number> {
  let n = 0
  for (const e of seed) {
    validateCurated(e)
    const r = await db.query<{ slug: string }>(
      `INSERT INTO kb_entries (slug, topic, title, kind, questions, answer, notes, status, updated_by)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,'approved','seed') ON CONFLICT (slug) DO NOTHING RETURNING slug`,
      [e.slug, e.topic, e.title, e.kind ?? 'answer', JSON.stringify(e.questions ?? []), e.answer, e.notes ?? null]
    )
    n += r.rows.length
  }
  return n
}
