/**
 * واجهة الإدارة /admin/api/* للوحة التحكم.
 * الدخول بكلمة سر المالك ⇒ رمز جلسة 30 يومًا (مخزَّن مُجزَّأ). العمليات الحساسة (تفعيل النشر التلقائي،
 * تغيير آلية التشغيل، حذف إجابة منشورة) تتطلب إعادة كلمة السر في الطلب نفسه.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Db } from '../db/index.js'
import { claudeMcpLastSeen } from '../mcp/server.js'
import { PlatformError, type PlatformClient } from '../platform/client.js'
import { FLAG_AR, getQuestion, publishAnswer, statistics, submitAnswer, TeacherError, type FlagReason } from '../core/questions.js'
import { loadSettings, saveSettings, type Settings } from '../core/settings.js'

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const SESSION_TTL = 30 * 86_400_000

export interface AdminDeps {
  db: Db
  platform: PlatformClient
  ownerPassword: string
  syncNow: () => Promise<unknown>
  apiKeyPresent: boolean
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

export async function platformHealth(platform: PlatformClient): Promise<{ ok: boolean; message: string }> {
  try {
    await platform.call('ping')
    return { ok: true, message: 'متصلة' }
  } catch (e) {
    const code = e instanceof PlatformError ? e.code : 'ERROR'
    const hint: Record<string, string> = { GATEWAY_DISABLED: 'البوابة مطفأة في المنصة (NOVA_TEACHER_SERVICE_KEY غير مضبوط)', UNAUTHORIZED: 'المفتاح لا يطابق بين الخادمين', UNKNOWN_TOOL: 'نسخة المنصة لا تحوي بوابة NOVA Teacher بعد', NO_SERVICE_KEY: 'مفتاح الخدمة غير مضبوط هنا', TIMEOUT: 'المنصة لا تستجيب', NETWORK: 'تعذّر الوصول إلى المنصة' }
    return { ok: false, message: `${hint[code] ?? 'تعذّر الاتصال'} (${code})` }
  }
}

/** حالة موصل Claude: متصل إن استُعمل خلال ساعتين (المهمة المجدولة كل ساعة) */
export async function mcpStatus(db: Db) {
  const last = await claudeMcpLastSeen(db)
  const lastCall = (await db.query<{ created_at: Date; tool: string; outcome: string }>('SELECT created_at, tool, outcome FROM mcp_calls ORDER BY id DESC LIMIT 1')).rows[0]
  const ageMin = last ? Math.round((Date.now() - last.getTime()) / 60_000) : null
  return { lastSeenAt: last?.toISOString() ?? null, minutesAgo: ageMin, state: ageMin === null ? 'never' : ageMin <= 120 ? 'connected' : 'stale', lastCall: lastCall ? { at: new Date(lastCall.created_at).toISOString(), tool: lastCall.tool, outcome: lastCall.outcome } : null }
}

const VIEWS: Record<string, string> = {
  all: `TRUE`,
  waiting: `q.status IN ('pending','in_progress')`,
  drafts: `q.status='draft'`,
  answered: `q.status='answered'`,
  attention: `q.status IN ('flagged','out_of_scope','publish_failed')`,
  ignored: `q.status IN ('ignored','duplicate','closed')`
}
export const STATUS_AR: Record<string, string> = {
  pending: 'منتظر',
  in_progress: 'قيد المعالجة',
  draft: 'مسودة بانتظار اعتمادك',
  answered: 'مُجاب ومنشور',
  publish_failed: 'فشل النشر',
  flagged: 'يحتاج تدخل الأستاذ',
  out_of_scope: 'خارج المواد المسموح بها',
  ignored: 'ليس سؤالًا علميًا',
  duplicate: 'مكرر',
  closed: 'مغلق'
}
const REASON_AR: Record<string, string> = {
  teacher_replied: 'ردّ الأستاذ بنفسه',
  comment_rejected: 'رفض الأستاذ التعليق',
  comment_deleted: 'حُذف التعليق',
  not_a_question: 'ليس استفسارًا علميًا',
  same_student_same_question: 'السؤال نفسه من التلميذ نفسه',
  subject_or_course_not_allowed: 'المادة أو الدورة غير مسموح بها',
  answer_deleted: 'حُذفت الإجابة من اللوحة',
  duplicate: 'مكرر'
}

export function createAdminApi(deps: AdminDeps) {
  const { db, platform } = deps
  const failures: number[] = []
  const locked = () => {
    const t = Date.now()
    while (failures.length && t - failures[0]! > 15 * 60_000) failures.shift()
    return failures.length >= 10
  }
  const passwordOk = (p: unknown) => typeof p === 'string' && deps.ownerPassword.length >= 8 && safeEqual(p, deps.ownerPassword)
  const requirePassword = (body: Record<string, unknown>) => {
    if (locked()) throw new HttpError(429, 'locked', 'محاولات خاطئة كثيرة — انتظر 15 دقيقة')
    if (!passwordOk(body.password)) {
      failures.push(Date.now())
      throw new HttpError(403, 'bad_password', 'أعد كتابة كلمة سر المالك للتأكيد')
    }
  }
  async function authed(req: IncomingMessage) {
    const m = /^Bearer (ntd_[\w-]{20,80})$/.exec(req.headers.authorization ?? '')
    if (!m) throw new HttpError(401, 'unauthorized', 'سجّل الدخول')
    const r = await db.query(`UPDATE admin_sessions SET last_used_at=now() WHERE token_hash=$1 AND expires_at > now() RETURNING token_hash`, [sha(m[1]!)])
    if (!r.rows.length) throw new HttpError(401, 'unauthorized', 'انتهت الجلسة')
  }
  const audit = (action: string, details: unknown) => db.query(`INSERT INTO audit_log (actor, action, details) VALUES ('owner',$1,$2)`, [action, JSON.stringify(details ?? {})])

  const qOut = (r: any) => ({
    id: r.id,
    body: r.body,
    askedAt: new Date(r.platform_created_at).toISOString(),
    lesson: { title: r.lesson_title, slug: r.lesson_slug, unit: r.unit, subject: r.subject, level: r.level, stream: r.stream, course: r.course_title },
    student: { ref: r.student_ref, level: r.student_level, stream: r.student_stream },
    hasImage: Boolean(r.has_image),
    status: r.status,
    statusLabel: STATUS_AR[r.status] ?? r.status,
    reason: r.flag_reason ? (FLAG_AR[r.flag_reason as FlagReason] ?? r.flag_reason) : r.status_reason ? (REASON_AR[r.status_reason] ?? r.status_reason) : null,
    note: r.flag_note,
    commentStatus: r.comment_status,
    answer: r.answer_id ? { id: r.answer_id, body: r.answer_body, state: r.answer_state, author: r.answer_author, source: r.answer_source, confidence: r.answer_confidence, basis: r.answer_basis, publishedAt: r.answer_published_at ? new Date(r.answer_published_at).toISOString() : null, error: r.answer_error } : null
  })
  const Q_SELECT = `SELECT q.*, a.id answer_id, a.body answer_body, a.state answer_state, a.author answer_author, a.source answer_source, a.confidence answer_confidence, a.basis answer_basis, a.published_at answer_published_at, a.publish_error answer_error
    FROM questions q LEFT JOIN LATERAL (SELECT * FROM answers x WHERE x.question_id=q.id AND x.state IN ('draft','published','failed') ORDER BY x.created_at DESC LIMIT 1) a ON true`

  type Handler = (body: any, params: string[], q: URLSearchParams) => Promise<unknown>
  const routes: [string, RegExp, Handler][] = [
    ['GET', /^dashboard$/, async () => {
      const s = await loadSettings(db)
      const week = (await db.query<{ day: string; q: number; a: number }>(`SELECT to_char(d, 'MM-DD') AS day,
          (SELECT count(*)::int FROM questions x WHERE (x.platform_created_at AT TIME ZONE 'Africa/Algiers')::date = d) AS q,
          (SELECT count(*)::int FROM answers y WHERE y.state='published' AND (y.published_at AT TIME ZONE 'Africa/Algiers')::date = d) AS a
        FROM generate_series((now() AT TIME ZONE 'Africa/Algiers')::date - 6, (now() AT TIME ZONE 'Africa/Algiers')::date, interval '1 day') AS d ORDER BY d`)).rows
      return { stats: await statistics(db), settings: { autoPublish: s.autoPublish, paused: s.paused, engine: s.engine, approveOnAnswer: s.approveOnAnswer }, mcp: await mcpStatus(db), platform: await platformHealth(platform), week }
    }],
    ['GET', /^questions$/, async (_b, _p, q) => {
      const view = VIEWS[q.get('view') ?? 'all'] ?? VIEWS.all!
      const params: unknown[] = []
      let where = view
      const term = (q.get('q') ?? '').trim()
      if (term) {
        params.push(`%${term.slice(0, 80)}%`)
        where += ` AND (q.body ILIKE $${params.length} OR q.lesson_title ILIKE $${params.length})`
      }
      const page = Math.max(0, Number(q.get('page') ?? 0) || 0)
      const rows = (await db.query(`${Q_SELECT} WHERE ${where} ORDER BY q.platform_created_at DESC LIMIT 50 OFFSET ${page * 50}`, params)).rows
      const total = Number((await db.query<{ n: number }>(`SELECT count(*)::int n FROM questions q WHERE ${where}`, params)).rows[0]?.n ?? 0)
      return { questions: rows.map(qOut), total, page }
    }],
    ['GET', /^questions\/([0-9a-f-]{36})$/, async (_b, [id]) => {
      const row = (await db.query(`${Q_SELECT} WHERE q.id=$1`, [id])).rows[0]
      if (!row) throw new HttpError(404, 'not_found', 'السؤال غير موجود')
      const history = (await db.query(`SELECT id, body, state, author, source, confidence, basis, published_at, edited_at, created_at FROM answers WHERE question_id=$1 ORDER BY created_at DESC`, [id])).rows
      return { question: qOut(row), history }
    }],
    // صورة التعليق (تُجلب من المنصة عند الطلب، لا تُخزَّن هنا)
    ['GET', /^questions\/([0-9a-f-]{36})\/image$/, async (_b, [id]) => {
      const q = await getQuestion(db, id!)
      if (!q.has_image) throw new HttpError(404, 'no_image', 'لا صورة لهذا السؤال')
      const img = await platform.commentImage(q.comment_id)
      return { mimeType: img.mimeType, base64: img.base64 }
    }],
    // المالك يجيب بنفسه (باسمه أو باسم الأستاذ الذكي) — يُنشر فورًا
    ['POST', /^questions\/([0-9a-f-]{36})\/answer$/, async (b, [id]) => {
      const text = String(b.body ?? '').trim()
      const asNova = b.author === 'NOVA_TEACHER'
      const r = await submitAnswer(db, platform, { questionId: id!, answer: text, confidence: 'high', basis: 'owner' }, 'owner', { author: asNova ? 'NOVA_TEACHER' : 'TEACHER' })
      await audit('owner_answer', { questionId: id, asNova })
      return r
    }],
    ['POST', /^questions\/([0-9a-f-]{36})\/requeue$/, async (_b, [id]) => {
      const q = await getQuestion(db, id!)
      if (['answered', 'draft'].includes(q.status)) throw new HttpError(400, 'has_answer', 'للسؤال إجابة: احذفها أولًا')
      await db.query(`UPDATE questions SET status='pending', flag_reason=NULL, flag_note=NULL, status_reason=NULL, claimed_at=NULL, updated_at=now() WHERE id=$1`, [id])
      await audit('requeue', { questionId: id })
      return { ok: true }
    }],
    ['POST', /^questions\/([0-9a-f-]{36})\/ignore$/, async (_b, [id]) => {
      await db.query(`UPDATE questions SET status='ignored', status_reason='not_a_question', claimed_at=NULL, updated_at=now() WHERE id=$1 AND status NOT IN ('answered')`, [id])
      await audit('ignore', { questionId: id })
      return { ok: true }
    }],
    ['GET', /^answers$/, async (_b, _p, q) => {
      const state = q.get('state')
      const rows = (
        await db.query(
          `SELECT a.*, q.body question, q.lesson_title, q.subject, q.level, q.stream FROM answers a JOIN questions q ON q.id=a.question_id ${state ? 'WHERE a.state=$1' : ''} ORDER BY a.created_at DESC LIMIT 200`,
          state ? [state] : []
        )
      ).rows
      return { answers: rows.map((r: any) => ({ id: r.id, questionId: r.question_id, question: r.question, lesson: r.lesson_title, subject: r.subject, level: r.level, stream: r.stream, body: r.body, state: r.state, author: r.author, source: r.source, confidence: r.confidence, basis: r.basis, publishedAt: r.published_at, editedAt: r.edited_at, createdAt: r.created_at, error: r.publish_error })) }
    }],
    // تعديل إجابة: المنشورة تُعدَّل في المنصة أيضًا
    ['PUT', /^answers\/([0-9a-f-]{36})$/, async (b, [id]) => {
      const text = String(b.body ?? '').trim()
      if (text.length < 2 || text.length > 3000) throw new HttpError(400, 'bad_answer', 'طول الإجابة غير صالح')
      const a = (await db.query<{ state: string }>(`SELECT state FROM answers WHERE id=$1`, [id])).rows[0]
      if (!a || !['draft', 'published', 'failed'].includes(a.state)) throw new HttpError(404, 'not_found', 'الإجابة غير موجودة أو محذوفة')
      const prev = (await db.query<{ body: string }>(`SELECT body FROM answers WHERE id=$1`, [id])).rows[0]!.body
      await db.query(`UPDATE answers SET body=$2, edited_at=now() WHERE id=$1`, [id, text])
      if (a.state === 'published') {
        const r = await publishAnswer(db, platform, id!)
        if (!r.ok) {
          await db.query(`UPDATE answers SET body=$2 WHERE id=$1`, [id, prev])
          throw new HttpError(502, 'publish_failed', `تعذّر تعديلها في المنصة: ${r.error}`)
        }
      }
      await audit('answer_edit', { answerId: id })
      return { ok: true }
    }],
    ['POST', /^answers\/([0-9a-f-]{36})\/publish$/, async (_b, [id]) => {
      const r = await publishAnswer(db, platform, id!)
      await audit('answer_publish', { answerId: id, ok: r.ok })
      if (!r.ok) throw new HttpError(502, 'publish_failed', `تعذّر النشر: ${r.error}`)
      return r
    }],
    // حذف إجابة: المنشورة تُسحب من المنصة (يلزم كلمة السر)، والسؤال يعود إلى «يحتاج تدخل الأستاذ»
    ['DELETE', /^answers\/([0-9a-f-]{36})$/, async (b, [id]) => {
      const a = (await db.query<{ state: string; question_id: string; comment_id: string; author: string }>(`SELECT a.state, a.question_id, a.author, q.comment_id FROM answers a JOIN questions q ON q.id=a.question_id WHERE a.id=$1`, [id])).rows[0]
      if (!a || !['draft', 'published', 'failed'].includes(a.state)) throw new HttpError(404, 'not_found', 'الإجابة غير موجودة')
      if (a.state === 'published') {
        requirePassword(b)
        if (a.author === 'NOVA_TEACHER') await platform.retractReply(a.comment_id)
      }
      await db.query(`UPDATE answers SET state='deleted' WHERE id=$1`, [id])
      await db.query(`UPDATE questions SET status='flagged', status_reason='answer_deleted', flag_reason=NULL, updated_at=now() WHERE id=$1 AND status<>'closed'`, [a.question_id])
      await audit('answer_delete', { answerId: id, wasPublished: a.state === 'published' })
      return { ok: true }
    }],
    ['GET', /^settings$/, async () => ({ settings: await loadSettings(db), apiKeyPresent: deps.apiKeyPresent })],
    ['PUT', /^settings$/, async (b) => {
      const cur = await loadSettings(db)
      const patch = b as Partial<Settings>
      if ((patch.autoPublish === true && !cur.autoPublish) || (patch.engine && patch.engine !== cur.engine)) requirePassword(b)
      if (patch.engine === 'claude_api' && !deps.apiKeyPresent) throw new HttpError(400, 'no_api_key', 'لا يوجد ANTHROPIC_API_KEY في إعدادات الخادم: آلية API غير متاحة بعد')
      const next = await saveSettings(db, patch)
      await audit('settings', { ...patch, password: undefined, teachingGuide: patch.teachingGuide !== undefined ? `(${String(patch.teachingGuide).length} حرفًا)` : undefined })
      return { settings: next }
    }],
    ['GET', /^scopes$/, async () => platform.listScopes()],
    ['GET', /^runs$/, async () => ({ runs: (await db.query(`SELECT * FROM runs ORDER BY started_at DESC LIMIT 100`)).rows, mcpCalls: (await db.query(`SELECT * FROM mcp_calls ORDER BY id DESC LIMIT 100`)).rows, mcp: await mcpStatus(db), platform: await platformHealth(platform) })],
    ['POST', /^sync$/, async () => ({ result: await deps.syncNow() })],
    ['GET', /^audit$/, async () => ({ audit: (await db.query(`SELECT * FROM audit_log ORDER BY id DESC LIMIT 200`)).rows })]
  ]

  return async function route(req: IncomingMessage, res: ServerResponse, url: URL, raw: string): Promise<boolean> {
    if (!url.pathname.startsWith('/admin/api/')) return false
    const json = (status: number, data: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
      res.end(JSON.stringify(data))
    }
    const path = url.pathname.slice('/admin/api/'.length)
    let body: Record<string, unknown> = {}
    try {
      body = raw ? JSON.parse(raw) : {}
    } catch {
      return json(400, { error: 'bad_json' }), true
    }
    try {
      if (path === 'login' && req.method === 'POST') {
        if (!deps.ownerPassword || deps.ownerPassword.length < 8) throw new HttpError(503, 'not_configured', 'كلمة سر المالك غير مضبوطة على الخادم (ADMIN_PASSWORD)')
        requirePassword(body)
        const token = `ntd_${randomBytes(30).toString('base64url')}`
        await db.query(`INSERT INTO admin_sessions (token_hash, expires_at) VALUES ($1,$2)`, [sha(token), new Date(Date.now() + SESSION_TTL)])
        await db.query(`DELETE FROM admin_sessions WHERE expires_at < now()`)
        return json(200, { token }), true
      }
      await authed(req)
      for (const [method, re, h] of routes) {
        const m = re.exec(path)
        if (m && req.method === method) return json(200, await h(body, m.slice(1), url.searchParams)), true
      }
      return json(404, { error: 'not_found' }), true
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { error: e.code, message: e.message }), true
      if (e instanceof TeacherError) return json(400, { error: e.code, message: e.message }), true
      if (e instanceof PlatformError) return json(502, { error: e.code, message: `المنصة: ${e.code}` }), true
      console.error('[admin]', (e as Error).message)
      return json(500, { error: 'internal', message: 'خطأ داخلي' }), true
    }
  }
}
