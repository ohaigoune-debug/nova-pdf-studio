/**
 * العمليات الأساسية على الأسئلة والإجابات — يستعملها موصل MCP ولوحة التحكم ومحرك API معًا.
 *
 * دورة حياة السؤال:
 *   pending ──(get_pending_questions)──▶ in_progress ──(submit_answer)──▶ answered (نشر تلقائي)
 *                                                    │                  └─▶ draft (بانتظار اعتماد المالك)
 *                                                    └─(flag_question)──▶ flagged (تدخل الأستاذ) | ignored (ليس سؤالًا)
 *   الحجز ينتهي بعد CLAIM_MINUTES فيعود السؤال إلى الطابور تلقائيًا إن لم يُجب.
 */
import type { Db } from '../db/index.js'
import { PlatformError, type PlatformClient } from './client.js'
import { loadSettings, type Settings } from './settings.js'

export const CLAIM_MINUTES = 30
export const ANSWER_MIN = 15
export const ANSWER_MAX = 3000

export class TeacherError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

export interface QuestionRow {
  id: string
  comment_id: string
  content_id: string
  lesson_slug: string | null
  lesson_title: string
  unit: string | null
  subject: string | null
  subject_code: string | null
  level: string | null
  stream: string | null
  course_id: string | null
  course_title: string | null
  student_ref: string
  student_level: string | null
  student_stream: string | null
  body: string
  has_image: boolean
  comment_status: string | null
  platform_created_at: Date
  status: string
  status_reason: string | null
  flag_reason: string | null
  flag_note: string | null
  claimed_at: Date | null
  created_at: Date
  updated_at: Date
}

const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null)

export function questionOut(q: QuestionRow) {
  return {
    questionId: q.id,
    question: q.body,
    hasImage: q.has_image,
    askedAt: iso(q.platform_created_at),
    lesson: { title: q.lesson_title, unit: q.unit, subject: q.subject, level: q.level, stream: q.stream, course: q.course_title },
    student: { ref: q.student_ref, level: q.student_level, stream: q.student_stream },
    status: q.status
  }
}

/** متاح للحجز: pending، أو in_progress انتهى حجزه */
const AVAILABLE = `(status='pending' OR (status='in_progress' AND claimed_at < now() - interval '${CLAIM_MINUTES} minutes'))`

export async function openRun(db: Db, kind: 'claude_mcp' | 'claude_api', fetched: number): Promise<string> {
  const r = await db.query<{ id: string }>(`INSERT INTO teacher_runs (kind, fetched, ok, finished_at) VALUES ($1,$2,$3,$4) RETURNING id`, [kind, fetched, fetched === 0 ? true : null, fetched === 0 ? new Date() : null])
  return r.rows[0]!.id
}

/** يحجز دفعة من الأسئلة المنتظرة (الأقدم أولًا) ويعيدها */
export async function claimPending(db: Db, limit: number, kind: 'claude_mcp' | 'claude_api' = 'claude_mcp') {
  const s = await loadSettings(db)
  if (s.paused) return { paused: true, runId: null as string | null, questions: [] as QuestionRow[], settings: s }
  const n = Math.min(Math.max(1, limit), s.batchSize)
  const rows = (
    await db.query<QuestionRow>(
      `UPDATE teacher_questions SET status='in_progress', claimed_at=now(), updated_at=now()
       WHERE id IN (SELECT id FROM teacher_questions WHERE ${AVAILABLE} ORDER BY platform_created_at LIMIT $1 FOR UPDATE SKIP LOCKED)
       RETURNING *`,
      [n]
    )
  ).rows.sort((a, b) => new Date(a.platform_created_at).getTime() - new Date(b.platform_created_at).getTime())
  const runId = await openRun(db, kind, rows.length)
  if (rows.length) await db.query(`UPDATE teacher_questions SET claim_run=$2 WHERE id = ANY($1::uuid[])`, [rows.map((r) => r.id), runId])
  return { paused: false, runId, questions: rows, settings: s }
}

export async function getQuestion(db: Db, id: string): Promise<QuestionRow> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new TeacherError('NOT_FOUND', 'السؤال غير موجود')
  const q = (await db.query<QuestionRow>('SELECT * FROM teacher_questions WHERE id=$1', [id])).rows[0]
  if (!q) throw new TeacherError('NOT_FOUND', 'السؤال غير موجود')
  return q
}

async function bumpRun(db: Db, runId: string | null, field: 'answered' | 'flagged' | 'skipped') {
  if (!runId) return
  await db.query(`UPDATE teacher_runs SET ${field}=${field}+1, finished_at=now(), ok=true WHERE id=$1`, [runId])
}

/** عبارات تدل على أن الجواب غير مؤكد: يجب أن يُحال السؤال لا أن يُجاب */
const UNSURE = /(لا\s*أعلم|لا\s*اعلم|لا\s*أعرف|لا\s*اعرف|لست\s*متأكد|غير\s*متأكد|ربما|قد\s*يكون\s*الجواب|لا\s*تتوفر|لم\s*أجد|لم\s*اجد|as an ai|je ne sais pas)/i

export interface SubmitInput {
  questionId: string
  answer: string
  confidence: 'high' | 'medium'
  basis: string
}

export async function submitAnswer(db: Db, platform: PlatformClient, input: SubmitInput, source: 'claude_mcp' | 'claude_api' | 'owner' = 'claude_mcp', opts: { author?: 'NOVA_TEACHER' | 'TEACHER' } = {}) {
  const s = await loadSettings(db)
  if (s.paused && source !== 'owner') throw new TeacherError('PAUSED', 'الأستاذ الذكي موقوف مؤقتًا من لوحة التحكم')
  const q = await getQuestion(db, input.questionId)
  const text = input.answer.trim()
  if (text.length < ANSWER_MIN || text.length > ANSWER_MAX) throw new TeacherError('BAD_ANSWER', `طول الإجابة بين ${ANSWER_MIN} و${ANSWER_MAX} حرفًا`)
  if (source !== 'owner' && UNSURE.test(text)) throw new TeacherError('UNSURE_ANSWER', 'الإجابة تحمل عدم يقين: لا تنشرها؛ استعمل flag_question بسبب NO_CONFIRMED_ANSWER')
  if (source !== 'owner' && (input.basis ?? '').trim().length < 3) throw new TeacherError('NO_BASIS', 'حدّد مصدر الإجابة من المادة المعتمدة في الحقل basis')
  const allowed = source === 'owner' ? ['pending', 'in_progress', 'flagged', 'out_of_scope', 'publish_failed', 'draft'] : ['pending', 'in_progress']
  if (!allowed.includes(q.status)) throw new TeacherError(q.status === 'answered' || q.status === 'draft' ? 'ALREADY_ANSWERED' : 'NOT_OPEN', q.status === 'answered' || q.status === 'draft' ? 'سبقت الإجابة عن هذا السؤال (منع التكرار)' : `السؤال ليس مفتوحًا للإجابة (الحالة: ${q.status})`)
  // المالك قد يجيب عن سؤال عنده مسودة: المسودة السابقة تُستبدل
  if (source === 'owner') await db.query(`UPDATE teacher_answers SET state='superseded' WHERE question_id=$1 AND state IN ('draft','failed')`, [q.id])
  let answerId: string
  try {
    answerId = (
      await db.query<{ id: string }>(
        `INSERT INTO teacher_answers (question_id, body, author, source, confidence, basis, state, run_id) VALUES ($1,$2,$3,$4,$5,$6,'draft',$7) RETURNING id`,
        [q.id, text, source === 'owner' ? (opts.author ?? 'TEACHER') : 'NOVA_TEACHER', source, source === 'owner' ? null : input.confidence, (input.basis ?? '').slice(0, 300) || null, q.status === 'in_progress' ? ((await db.query<{ claim_run: string | null }>('SELECT claim_run FROM teacher_questions WHERE id=$1', [q.id])).rows[0]?.claim_run ?? null) : null]
      )
    ).rows[0]!.id
  } catch (e) {
    if (/answers_live_uq|unique/i.test((e as Error).message)) throw new TeacherError('ALREADY_ANSWERED', 'سبقت الإجابة عن هذا السؤال (منع التكرار)')
    throw e
  }
  const runId = (await db.query<{ claim_run: string | null }>('SELECT claim_run FROM teacher_questions WHERE id=$1', [q.id])).rows[0]?.claim_run ?? null
  if (source !== 'owner') await bumpRun(db, runId, 'answered')
  if (source === 'owner' || s.autoPublish) {
    const r = await publishAnswer(db, platform, answerId, s)
    return { answerId, questionId: q.id, state: r.ok ? 'published' : 'failed', ...(r.ok ? {} : { error: r.error }) }
  }
  await db.query(`UPDATE teacher_questions SET status='draft', claimed_at=NULL, updated_at=now() WHERE id=$1`, [q.id])
  return { answerId, questionId: q.id, state: 'draft' as const }
}

/** نشر إجابة (مسودة أو فاشلة أو تعديل لإجابة منشورة) في المنصة */
export async function publishAnswer(db: Db, platform: PlatformClient, answerId: string, s?: Settings): Promise<{ ok: boolean; error?: string }> {
  const settings = s ?? (await loadSettings(db))
  const a = (await db.query<{ id: string; question_id: string; body: string; author: 'NOVA_TEACHER' | 'TEACHER'; state: string; comment_id: string }>(`SELECT a.*, q.comment_id FROM teacher_answers a JOIN teacher_questions q ON q.id=a.question_id WHERE a.id=$1`, [answerId])).rows[0]
  if (!a) throw new TeacherError('NOT_FOUND', 'الإجابة غير موجودة')
  if (!['draft', 'failed', 'published'].includes(a.state)) throw new TeacherError('NOT_PUBLISHABLE', 'هذه الإجابة محذوفة أو مستبدَلة')
  try {
    await platform.publishReply({ commentId: a.comment_id, reply: a.body, author: a.author, approve: settings.approveOnAnswer })
    await db.query(`UPDATE teacher_answers SET state='published', published_at=coalesce(published_at, now()), publish_error=NULL WHERE id=$1`, [a.id])
    await db.query(`UPDATE teacher_questions SET status='answered', status_reason=NULL, claimed_at=NULL, updated_at=now() WHERE id=$1`, [a.question_id])
    return { ok: true }
  } catch (e) {
    const code = e instanceof PlatformError ? e.code : 'ERROR'
    if (code === 'COMMENT_HUMAN_REPLIED') {
      await db.query(`UPDATE teacher_answers SET state='superseded', publish_error=$2 WHERE id=$1`, [a.id, code])
      await db.query(`UPDATE teacher_questions SET status='closed', status_reason='teacher_replied', claimed_at=NULL, updated_at=now() WHERE id=$1`, [a.question_id])
      return { ok: false, error: 'ردّ الأستاذ بنفسه على هذا التعليق' }
    }
    if (a.state !== 'published') {
      await db.query(`UPDATE teacher_answers SET state='failed', publish_error=$2 WHERE id=$1`, [a.id, code])
      await db.query(`UPDATE teacher_questions SET status='publish_failed', claimed_at=NULL, updated_at=now() WHERE id=$1`, [a.question_id])
    } else await db.query(`UPDATE teacher_answers SET publish_error=$2 WHERE id=$1`, [a.id, code])
    return { ok: false, error: code }
  }
}

export const FLAG_REASONS = ['NO_CONFIRMED_ANSWER', 'OUT_OF_MATERIAL', 'NEEDS_TEACHER', 'NOT_A_QUESTION', 'INAPPROPRIATE', 'DUPLICATE'] as const
export type FlagReason = (typeof FLAG_REASONS)[number]
export const FLAG_AR: Record<FlagReason, string> = {
  NO_CONFIRMED_ANSWER: 'لا جواب مؤكد في المادة المعتمدة',
  OUT_OF_MATERIAL: 'خارج المادة المعتمدة',
  NEEDS_TEACHER: 'يحتاج رأي الأستاذ',
  NOT_A_QUESTION: 'ليس استفسارًا علميًا',
  INAPPROPRIATE: 'تعليق غير لائق',
  DUPLICATE: 'سؤال مكرر'
}

export async function flagQuestion(db: Db, input: { questionId: string; reason: FlagReason; note?: string }) {
  const q = await getQuestion(db, input.questionId)
  if (!['pending', 'in_progress'].includes(q.status)) throw new TeacherError('NOT_OPEN', `السؤال ليس مفتوحًا (الحالة: ${q.status})`)
  const quiet = input.reason === 'NOT_A_QUESTION' || input.reason === 'DUPLICATE'
  const status = quiet ? (input.reason === 'DUPLICATE' ? 'duplicate' : 'ignored') : 'flagged'
  await db.query(`UPDATE teacher_questions SET status=$2, flag_reason=$3, flag_note=$4, status_reason=$5, claimed_at=NULL, updated_at=now() WHERE id=$1`, [q.id, status, input.reason, (input.note ?? '').slice(0, 500) || null, quiet ? input.reason.toLowerCase() : null])
  await bumpRun(db, q.status === 'in_progress' ? ((await db.query<{ claim_run: string | null }>('SELECT claim_run FROM teacher_questions WHERE id=$1', [q.id])).rows[0]?.claim_run ?? null) : null, quiet ? 'skipped' : 'flagged')
  return { questionId: q.id, status, reason: FLAG_AR[input.reason] }
}

/** أسئلة وإجابات سابقة للتلميذ نفسه في الحصة نفسها (من قاعدتنا) — لتفادي التكرار وبناء الجواب على ما سبق */
export async function previousExchanges(db: Db, q: QuestionRow) {
  const rows = (
    await db.query<{ body: string; answer: string | null; at: Date }>(
      `SELECT q.body, a.body AS answer, q.platform_created_at AS at FROM teacher_questions q LEFT JOIN teacher_answers a ON a.question_id=q.id AND a.state='published'
       WHERE q.content_id=$1 AND q.student_ref=$2 AND q.id<>$3 ORDER BY q.platform_created_at DESC LIMIT 5`,
      [q.content_id, q.student_ref, q.id]
    )
  ).rows
  return rows.map((r) => ({ question: r.body, answer: r.answer, at: iso(r.at) }))
}

export async function statistics(db: Db) {
  const counts = Object.fromEntries((await db.query<{ status: string; n: number }>(`SELECT status, count(*)::int n FROM teacher_questions GROUP BY status`)).rows.map((r) => [r.status, r.n]))
  const today = `(created_at AT TIME ZONE 'Africa/Algiers')::date = (now() AT TIME ZONE 'Africa/Algiers')::date`
  const one = async (sql: string) => Number(Object.values((await db.query<Record<string, unknown>>(sql)).rows[0] ?? { v: 0 })[0] ?? 0)
  const questionsToday = await one(`SELECT count(*) FROM teacher_questions WHERE ${today}`)
  const answersToday = await one(`SELECT count(*) FROM teacher_answers WHERE state='published' AND (published_at AT TIME ZONE 'Africa/Algiers')::date = (now() AT TIME ZONE 'Africa/Algiers')::date`)
  const avgMinutes = await one(`SELECT coalesce(round(avg(extract(epoch FROM (a.published_at - q.platform_created_at))/60)),0)::int FROM teacher_answers a JOIN teacher_questions q ON q.id=a.question_id WHERE a.state='published' AND a.published_at > now() - interval '7 days'`)
  const lastRun = (await db.query<{ kind: string; finished_at: Date; answered: number; flagged: number; fetched: number }>(`SELECT kind, finished_at, answered, flagged, fetched FROM teacher_runs WHERE kind<>'sync' AND ok IS TRUE ORDER BY finished_at DESC NULLS LAST LIMIT 1`)).rows[0]
  const sync = (await db.query<{ last_sync_at: Date | null; last_sync_ok: boolean | null; last_error: string | null }>('SELECT last_sync_at, last_sync_ok, last_error FROM teacher_sync_state WHERE id=1')).rows[0]
  const c = (k: string) => Number(counts[k] ?? 0)
  return {
    total: Object.values(counts).reduce((a, b) => a + Number(b), 0),
    waiting: c('pending') + c('in_progress'),
    drafts: c('draft'),
    answered: c('answered'),
    needsTeacher: c('flagged') + c('out_of_scope') + c('publish_failed'),
    ignored: c('ignored') + c('duplicate'),
    closed: c('closed'),
    byStatus: counts,
    today: { questions: questionsToday, published: answersToday },
    avgMinutesToAnswer7d: avgMinutes,
    lastSuccessfulRun: lastRun ? { engine: lastRun.kind, at: iso(lastRun.finished_at), fetched: lastRun.fetched, answered: lastRun.answered, flagged: lastRun.flagged } : null,
    lastSync: sync ? { at: iso(sync.last_sync_at), ok: sync.last_sync_ok, error: sync.last_error } : null
  }
}
