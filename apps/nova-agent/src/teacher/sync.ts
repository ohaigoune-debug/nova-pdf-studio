/**
 * المزامنة مع المنصة:
 *  1) جلب التعليقات الجديدة بالمؤشر وإدراجها مرة واحدة (comment_id فريد).
 *  2) تصنيف أولي: ليس سؤالًا / خارج النطاق / مكرر / أجاب عنه الأستاذ ⇒ لا يصل إلى Claude.
 *  3) مطابقة حالات الأسئلة المفتوحة مع المنصة: ردّ بشري، رفض، حذف ⇒ يُغلق السؤال عندنا.
 *  4) إعادة محاولة نشر الإجابات التي فشل نشرها.
 */
import type { Db } from '../db/index.js'
import type { Cursor, PlatformClient, PlatformComment } from './client.js'
import { classify, fingerprint } from './classify.js'
import { publishAnswer } from './questions.js'
import { inScope, loadSettings, type Settings } from './settings.js'

export interface SyncResult {
  fetched: number
  inserted: number
  ignored: number
  outOfScope: number
  duplicates: number
  closed: number
  republished: number
}

async function insertComment(db: Db, s: Settings, c: PlatformComment): Promise<'inserted' | 'ignored' | 'out_of_scope' | 'duplicate' | 'closed' | 'exists'> {
  const fp = fingerprint(c.body)
  let status: string = 'pending'
  let reason: string | null = null
  let dupOf: string | null = null
  if (c.hasReply && c.replyAuthor === 'TEACHER') {
    status = 'closed'
    reason = 'teacher_replied'
  } else if (!c.hasImage && classify(c.body) === 'not_question') {
    status = 'ignored'
    reason = 'not_a_question'
  } else {
    const dup = c.hasImage ? undefined : (await db.query<{ id: string }>(`SELECT id FROM teacher_questions WHERE content_id=$1 AND student_ref=$2 AND fingerprint=$3 AND status NOT IN ('ignored','closed') ORDER BY platform_created_at LIMIT 1`, [c.lesson.contentId, c.studentRef, fp])).rows[0]
    if (dup) {
      status = 'duplicate'
      reason = 'same_student_same_question'
      dupOf = dup.id
    } else if (!inScope(s, { subjectCode: c.lesson.subjectCode, courseId: c.lesson.course?.id ?? null })) {
      status = 'out_of_scope'
      reason = 'subject_or_course_not_allowed'
    }
  }
  const r = await db.query(
    `INSERT INTO teacher_questions (comment_id, content_id, lesson_slug, lesson_title, unit, subject, subject_code, level, stream, course_id, course_title, student_ref, student_level, student_stream, body, fingerprint, comment_status, platform_created_at, status, status_reason, duplicate_of, has_image)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22) ON CONFLICT (comment_id) DO NOTHING RETURNING id`,
    [c.commentId, c.lesson.contentId, c.lesson.slug, c.lesson.title, c.lesson.unit, c.lesson.subject, c.lesson.subjectCode, c.lesson.level, c.lesson.stream, c.lesson.course?.id ?? null, c.lesson.course?.title ?? null, c.studentRef, c.studentLevel, c.studentStream, c.body, fp, c.status, c.createdAt, status, reason, dupOf, Boolean(c.hasImage)]
  )
  if (!r.rows.length) return 'exists'
  return status === 'pending' ? 'inserted' : (status as 'ignored' | 'out_of_scope' | 'duplicate' | 'closed')
}

/** مطابقة الأسئلة المفتوحة مع حالتها الحالية في المنصة */
async function reconcile(db: Db, platform: PlatformClient): Promise<number> {
  const open = (await db.query<{ id: string; comment_id: string; status: string }>(`SELECT id, comment_id, status FROM teacher_questions WHERE status IN ('pending','in_progress','draft','flagged','out_of_scope','publish_failed','answered') AND platform_created_at > now() - interval '14 days' ORDER BY platform_created_at DESC LIMIT 200`)).rows
  if (!open.length) return 0
  const { states } = await platform.commentStates(open.map((q) => q.comment_id))
  const byComment = new Map(states.map((s) => [s.commentId, s]))
  let closed = 0
  for (const q of open) {
    const st = byComment.get(q.comment_id)
    if (!st) continue
    let reason: string | null = null
    if (!st.exists) reason = 'comment_deleted'
    else if (st.status === 'REJECTED') reason = 'comment_rejected'
    else if (st.replyAuthor === 'TEACHER') reason = 'teacher_replied'
    if (reason) {
      await db.query(`UPDATE teacher_questions SET status='closed', status_reason=$2, claimed_at=NULL, updated_at=now() WHERE id=$1`, [q.id, reason])
      // ردّ الأستاذ يحلّ محلّ إجابتنا في المنصة، والتعليق المرفوض أو المحذوف لا إجابة له: إجابتنا تصبح «مستبدَلة»
      await db.query(`UPDATE teacher_answers SET state='superseded' WHERE question_id=$1 AND state IN ('draft','failed','published')`, [q.id])
      closed++
    } else if (st.status) {
      await db.query(`UPDATE teacher_questions SET comment_status=$2 WHERE id=$1 AND comment_status IS DISTINCT FROM $2`, [q.id, st.status])
    }
  }
  return closed
}

export async function syncOnce(db: Db, platform: PlatformClient, opts: { maxPages?: number } = {}): Promise<SyncResult> {
  const s = await loadSettings(db)
  const run = (await db.query<{ id: string }>(`INSERT INTO teacher_runs (kind) VALUES ('sync') RETURNING id`)).rows[0]!.id
  const res: SyncResult = { fetched: 0, inserted: 0, ignored: 0, outOfScope: 0, duplicates: 0, closed: 0, republished: 0 }
  try {
    let cursor = ((await db.query<{ cursor: Cursor | null }>('SELECT cursor FROM teacher_sync_state WHERE id=1')).rows[0]?.cursor ?? null) as Cursor | null
    for (let page = 0; page < (opts.maxPages ?? 10); page++) {
      const { comments, next } = await platform.listNewComments(cursor, 50)
      for (const c of comments) {
        res.fetched++
        const r = await insertComment(db, s, c)
        if (r === 'inserted') res.inserted++
        else if (r === 'ignored') res.ignored++
        else if (r === 'out_of_scope') res.outOfScope++
        else if (r === 'duplicate') res.duplicates++
        else if (r === 'closed') res.closed++
      }
      if (next) {
        cursor = next
        await db.query('UPDATE teacher_sync_state SET cursor=$1 WHERE id=1', [JSON.stringify(next)])
      }
      if (comments.length < 50) break
    }
    res.closed += await reconcile(db, platform)
    // إعادة محاولة النشر الفاشل (مرة كل مزامنة)
    const failed = (await db.query<{ id: string }>(`SELECT a.id FROM teacher_answers a JOIN teacher_questions q ON q.id=a.question_id WHERE a.state='failed' AND q.status='publish_failed' ORDER BY a.created_at LIMIT 20`)).rows
    for (const f of failed) if ((await publishAnswer(db, platform, f.id, s).catch(() => ({ ok: false }))).ok) res.republished++
    await db.query(`UPDATE teacher_sync_state SET last_sync_at=now(), last_sync_ok=true, last_error=NULL WHERE id=1`)
    await db.query(`UPDATE teacher_runs SET finished_at=now(), ok=true, fetched=$2, skipped=$3 WHERE id=$1`, [run, res.fetched, res.ignored + res.duplicates + res.outOfScope])
    return res
  } catch (e) {
    const msg = (e as Error).message.slice(0, 300)
    await db.query(`UPDATE teacher_sync_state SET last_sync_at=now(), last_sync_ok=false, last_error=$1 WHERE id=1`, [msg])
    await db.query(`UPDATE teacher_runs SET finished_at=now(), ok=false, fetched=$2, error=$3 WHERE id=$1`, [run, res.fetched, msg])
    throw e
  }
}
