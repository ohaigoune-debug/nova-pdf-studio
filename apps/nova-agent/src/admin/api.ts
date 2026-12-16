/**
 * واجهة الإدارة /admin/api/* — تخدم تطبيق الآيفون ولوحة الويب معًا.
 * الدخول بكلمة سر المالك (نفسها كلمة موصل Claude) ⇒ رمز جلسة 30 يومًا (مخزَّن مُجزَّأ).
 * العمليات الحساسة (اعتماد محرك مدفوع، تفعيل المدفوع، البتّ في الموافقات) تتطلب إعادة إرسال كلمة السر
 * في الطلب نفسه — التطبيق لا يرسلها إلا بعد بصمة الوجه. التحقق في الخادم، لا في التطبيق.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { applyEngineSettings, AdminError, enginesView, testConnection, type AdminActor, type SettingsPatch } from '../ai/admin.js'
import type { EngineDeps } from '../ai/engine.js'
import type { Db } from '../db/index.js'
import { addDocument, type KbInput } from '../kb/index.js'
import { extractText, fileTypeOf, MAX_KB_FILE_BYTES } from '../kb/extract.js'
import { report, staffReply } from '../mcp/backend.js'
import { claudeMcpLastSeen } from '../mcp/server.js'
import { broadcastsSummary, createBroadcast } from '../telegram/bot.js'
import type { PlatformClient } from '../platform/client.js'
import { redact } from '../policy/redact.js'
import { voicemailAudio } from '../platform/inbox.js'
import { loadEngineSettings } from '../worker.js'
import { SENSITIVE_ACTIONS, type SensitiveAction } from '../policy/catalog.js'
import type { TeacherDeps } from '../teacher/mcp.js'
import { FLAG_AR, publishAnswer, statistics as teacherStats, submitAnswer, TeacherError, type FlagReason } from '../teacher/questions.js'
import { loadSettings as loadTeacherSettings, saveSettings as saveTeacherSettings } from '../teacher/settings.js'
import { syncOnce as teacherSync } from '../teacher/sync.js'

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const SESSION_TTL = 30 * 86_400_000
export const ACTION_AR: Record<SensitiveAction, string> = {
  ACTIVATE_SUBSCRIPTION: 'تفعيل اشتراك',
  EXTEND_SUBSCRIPTION: 'تمديد اشتراك',
  CHANGE_PRICE: 'تغيير سعر',
  GRANT_DISCOUNT: 'تخفيض',
  CANCEL_ORDER: 'إلغاء طلب',
  REFUND: 'استرجاع مبلغ',
  DELETE_ACCOUNT: 'حذف حساب',
  EDIT_EXAM_RESULT: 'تعديل نتيجة',
  CHANGE_PAYMENT_DATA: 'تغيير بيانات الدفع',
  CHANGE_USER_ROLE: 'تغيير صلاحيات'
}

export interface AdminDeps {
  db: Db
  platform: PlatformClient
  ownerPassword: string
  engine: Pick<EngineDeps, 'ledger' | 'keyFor' | 'breakers' | 'fetchImpl'>
  /** بوت تليغرام مضبوط على الخادم؟ */
  telegram?: boolean
  /** «أستاذ نوفا الذكي» (null = مفتاح بوابة الأستاذ غير مضبوط) */
  teacher?: TeacherDeps | null
}

/** مرشّحات تبويب الأستاذ في التطبيق */
const TEACHER_FILTERS: Record<string, string[]> = {
  drafts: ['draft'],
  waiting: ['pending', 'in_progress'],
  needs: ['flagged', 'out_of_scope', 'publish_failed'],
  answered: ['answered'],
  ignored: ['ignored', 'duplicate', 'closed']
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
    await platform.call('list_available_courses', 'health', {})
    return { ok: true, message: 'متصلة' }
  } catch (e) {
    const code = (e as { code?: string }).code ?? (e as Error).name
    const status = (e as { status?: number }).status
    const hint: Record<string, string> = { GATEWAY_DISABLED: 'البوابة مطفأة في المنصة (المفتاح غير مضبوط)', UNAUTHORIZED: 'المفتاح لا يطابق بين الخادمين', UNKNOWN_TOOL: 'نسخة المنصة لا تحوي البوابة بعد', HTTP_ERROR: 'المنصة لا تستجيب كما يجب' }
    return { ok: false, message: `${hint[code] ?? 'تعذّر الاتصال'} (${code}${status ? ` ${status}` : ''})` }
  }
}

/** رد ثنائي (تسجيل صوتي) بدل JSON */
class RawBody {
  constructor(
    readonly mime: string,
    readonly bytes: Buffer
  ) {}
}

function audioOf(attachments: unknown): string | null {
  const a = (typeof attachments === 'string' ? JSON.parse(attachments) : attachments) as { type?: string; source?: string; id?: string }[] | null
  const x = Array.isArray(a) ? a.find((y) => y?.type === 'audio' && y.source === 'platform_voicemail' && typeof y.id === 'string') : null
  return x?.id ?? null
}

export function createAdminApi(deps: AdminDeps) {
  const { db } = deps
  const failures: number[] = []
  const locked = () => {
    const t = Date.now()
    while (failures.length && t - failures[0]! > 15 * 60_000) failures.shift()
    return failures.length >= 10
  }
  const passwordOk = (p: unknown) => typeof p === 'string' && deps.ownerPassword.length >= 8 && safeEqual(p, deps.ownerPassword)

  async function actor(req: IncomingMessage, body: Record<string, unknown>): Promise<AdminActor> {
    const m = /^Bearer (nad_[\w-]{20,80})$/.exec(req.headers.authorization ?? '')
    if (!m) throw new HttpError(401, 'unauthorized', 'سجّل الدخول')
    const r = await db.query(`UPDATE admin_sessions SET last_used_at=now() WHERE token_hash=$1 AND expires_at > now() RETURNING token_hash`, [sha(m[1]!)])
    if (!r.rows.length) throw new HttpError(401, 'unauthorized', 'انتهت الجلسة')
    let reauthAt: Date | undefined
    if (body.password !== undefined) {
      if (locked()) throw new HttpError(429, 'locked', 'محاولات خاطئة كثيرة — انتظر 15 دقيقة')
      if (!passwordOk(body.password)) {
        failures.push(Date.now())
        throw new HttpError(403, 'bad_password', 'كلمة السر غير صحيحة')
      }
      reauthAt = new Date()
    }
    return { id: 'owner', role: 'admin', reauthAt }
  }

  const audit = (action: string, details: unknown) => db.query(`INSERT INTO audit_log (actor, action, details) VALUES ('owner',$1,$2)`, [action, JSON.stringify(details)])
  const setting = async (key: string, value: unknown) => db.query(`INSERT INTO settings (key, value, updated_by) VALUES ($1,$2,'owner') ON CONFLICT (key) DO UPDATE SET value=$2, updated_by='owner', updated_at=now()`, [key, JSON.stringify(value)])

  async function engines() {
    const s = await loadEngineSettings(db)
    const ledger = deps.engine.ledger as { refresh?: () => Promise<void> }
    if (typeof ledger.refresh === 'function') await ledger.refresh()
    return { s, view: enginesView(s, { ...deps.engine, settings: s }, { claudeMcpLastSeenAt: await claudeMcpLastSeen(db) }) }
  }

  const convSelect = `SELECT c.id, c.channel, c.display_name, c.needs_human, c.needs_human_reason, c.auto_reply_paused, c.awaiting_claude_since IS NOT NULL awaiting, c.status,
      (SELECT text FROM messages m WHERE m.conversation_id=c.id ORDER BY created_at DESC LIMIT 1) last_text,
      (SELECT max(created_at) FROM messages m WHERE m.conversation_id=c.id) last_at
    FROM conversations c`
  const convOut = (r: any) => ({ id: r.id, channel: r.channel, displayName: r.display_name, lastText: r.last_text ? redact(r.last_text).slice(0, 200) : null, lastAt: r.last_at ? new Date(r.last_at).toISOString() : null, needsHuman: r.needs_human, needsHumanReason: r.needs_human_reason, autoReplyPaused: r.auto_reply_paused, awaitingClaude: r.awaiting, status: r.status })

  type Handler = (a: AdminActor, body: any, params: string[], q: URLSearchParams) => Promise<unknown>
  const routes: [string, RegExp, Handler][] = [
    // ── «أستاذ نوفا الذكي»: أسئلة التلاميذ تحت الدروس ──
    ['GET', /^teacher$/, async () => {
      const settings = await loadTeacherSettings(db)
      return { enabled: Boolean(deps.teacher), stats: await teacherStats(db), settings: { autoPublish: settings.autoPublish, approveOnAnswer: settings.approveOnAnswer, paused: settings.paused, teachingGuide: settings.teachingGuide, syncMinutes: settings.syncMinutes } }
    }],
    ['GET', /^teacher\/questions$/, async (_a, _b, _p, q) => {
      const statuses = TEACHER_FILTERS[q.get('filter') ?? 'drafts'] ?? TEACHER_FILTERS.drafts!
      const rows = (
        await db.query<any>(
          `SELECT q.*, a.id AS answer_id, a.body AS answer_body, a.state AS answer_state, a.author AS answer_author, a.basis AS answer_basis, a.confidence AS answer_confidence, a.publish_error
           FROM teacher_questions q LEFT JOIN teacher_answers a ON a.question_id=q.id AND a.state IN ('draft','published','failed')
           WHERE q.status = ANY($1::text[]) ORDER BY q.platform_created_at DESC LIMIT 100`,
          [statuses]
        )
      ).rows
      return {
        questions: rows.map((r) => ({
          id: r.id,
          question: r.body,
          hasImage: r.has_image,
          askedAt: new Date(r.platform_created_at).toISOString(),
          lesson: r.lesson_title,
          course: r.course_title,
          level: r.student_level ?? r.level,
          stream: r.student_stream ?? r.stream,
          status: r.status,
          flagReason: r.flag_reason ? (FLAG_AR[r.flag_reason as FlagReason] ?? r.flag_reason) : null,
          flagNote: r.flag_note,
          answer: r.answer_id ? { id: r.answer_id, text: r.answer_body, state: r.answer_state, author: r.answer_author, basis: r.answer_basis, confidence: r.answer_confidence, error: r.publish_error } : null
        }))
      }
    }],
    ['POST', /^teacher\/questions\/([0-9a-f-]{36})\/publish$/, async (_a, b, [id]) => {
      if (!deps.teacher) throw new HttpError(503, 'teacher_disabled', 'أستاذ نوفا الذكي غير مفعّل على الخادم')
      const ans = (await db.query<{ id: string; body: string }>(`SELECT id, body FROM teacher_answers WHERE question_id=$1 AND state IN ('draft','failed') LIMIT 1`, [id])).rows[0]
      if (!ans) throw new HttpError(404, 'no_draft', 'لا مسودة لهذا السؤال')
      const text = typeof b.text === 'string' ? b.text.trim() : ''
      if (text && text !== ans.body) {
        if (text.length < 15 || text.length > 3000) throw new HttpError(400, 'invalid', 'طول الإجابة بين 15 و3000 حرف')
        await db.query(`UPDATE teacher_answers SET body=$2, edited_at=now() WHERE id=$1`, [ans.id, text])
      }
      const r = await publishAnswer(db, deps.teacher.platform, ans.id)
      await audit('teacher_publish', { questionId: id, edited: Boolean(text && text !== ans.body), ok: r.ok })
      if (!r.ok) throw new HttpError(502, 'publish_failed', `تعذّر النشر في المنصة: ${r.error}`)
      return { ok: true }
    }],
    ['POST', /^teacher\/questions\/([0-9a-f-]{36})\/answer$/, async (_a, b, [id]) => {
      if (!deps.teacher) throw new HttpError(503, 'teacher_disabled', 'أستاذ نوفا الذكي غير مفعّل على الخادم')
      try {
        const r = await submitAnswer(db, deps.teacher.platform, { questionId: id!, answer: String(b.text ?? ''), confidence: 'high', basis: 'الأستاذ' }, 'owner', { author: 'TEACHER' })
        await audit('teacher_owner_answer', { questionId: id, state: r.state })
        if (r.state !== 'published') throw new HttpError(502, 'publish_failed', 'تعذّر النشر في المنصة')
        return { ok: true }
      } catch (e) {
        if (e instanceof TeacherError) throw new HttpError(400, e.code.toLowerCase(), e.message)
        throw e
      }
    }],
    ['POST', /^teacher\/questions\/([0-9a-f-]{36})\/ignore$/, async (_a, _b, [id]) => {
      const r = await db.query(`UPDATE teacher_questions SET status='ignored', status_reason='owner_ignored', claimed_at=NULL, updated_at=now() WHERE id=$1 AND status NOT IN ('answered','closed') RETURNING id`, [id])
      if (!r.rows.length) throw new HttpError(409, 'not_open', 'السؤال مُجاب أو مغلق')
      await db.query(`UPDATE teacher_answers SET state='superseded' WHERE question_id=$1 AND state IN ('draft','failed')`, [id])
      await audit('teacher_ignore', { questionId: id })
      return { ok: true }
    }],
    ['PUT', /^teacher\/settings$/, async (a, b) => {
      // تفعيل النشر التلقائي عملية حساسة: الأجوبة تظهر للتلاميذ دون مراجعة
      if (b.autoPublish === true && !a.reauthAt) throw new HttpError(403, 'reauth_required', 'تأكيد الهوية مطلوب')
      const patch: Record<string, unknown> = {}
      for (const k of ['autoPublish', 'approveOnAnswer', 'paused'] as const) if (typeof b[k] === 'boolean') patch[k] = b[k]
      if (typeof b.teachingGuide === 'string') patch.teachingGuide = b.teachingGuide
      const s = await saveTeacherSettings(db, patch)
      await audit('teacher_settings', patch)
      return { ok: true, settings: { autoPublish: s.autoPublish, approveOnAnswer: s.approveOnAnswer, paused: s.paused, teachingGuide: s.teachingGuide, syncMinutes: s.syncMinutes } }
    }],
    ['POST', /^teacher\/sync$/, async () => {
      if (!deps.teacher) throw new HttpError(503, 'teacher_disabled', 'أستاذ نوفا الذكي غير مفعّل على الخادم')
      try {
        return { ok: true, ...(await teacherSync(db, deps.teacher.platform)) }
      } catch (e) {
        throw new HttpError(502, 'sync_failed', `تعذّر الاتصال ببوابة الأستاذ في المنصة: ${(e as Error).message.slice(0, 120)}`)
      }
    }],
    ['GET', /^dashboard$/, async () => {
      const today = `(m.created_at AT TIME ZONE 'Africa/Algiers')::date = (now() AT TIME ZONE 'Africa/Algiers')::date`
      const one = async (sql: string, params: unknown[] = []) => Number(Object.values((await db.query<Record<string, unknown>>(sql, params)).rows[0] ?? { v: 0 })[0] ?? 0)
      const messages = await one(`SELECT count(*) FROM messages m WHERE m.direction='in' AND ${today}`)
      const conversations = await one(`SELECT count(DISTINCT m.conversation_id) FROM messages m WHERE m.direction='in' AND ${today}`)
      const autoReplies = await one(`SELECT count(*) FROM messages m WHERE m.author='bot' AND ${today}`)
      const solved = await one(`SELECT count(DISTINCT m.conversation_id) FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.author='bot' AND NOT c.needs_human AND ${today}`)
      const avg = await one(`SELECT coalesce(avg(extract(epoch FROM (o.created_at - m.created_at))),0)::int FROM messages m JOIN LATERAL (SELECT created_at FROM messages o WHERE o.conversation_id=m.conversation_id AND o.direction='out' AND o.created_at > m.created_at ORDER BY created_at LIMIT 1) o ON true WHERE m.direction='in' AND ${today}`)
      const needsHuman = await one(`SELECT count(*) FROM conversations WHERE needs_human`)
      const pendingApprovals = await one(`SELECT count(*) FROM approvals WHERE status='PENDING'`)
      const cost = await one(`SELECT coalesce(sum(cost_usd),0)::float FROM ai_usage WHERE day=(now() AT TIME ZONE 'Africa/Algiers')::date`)
      const kill = (await db.query<{ value: unknown }>(`SELECT value FROM settings WHERE key='kill_switch'`)).rows[0]?.value === true
      const week = (await db.query<{ day: string; n: number }>(`SELECT to_char(d, 'MM-DD') AS day, (SELECT count(*)::int FROM messages m WHERE m.direction='in' AND (m.created_at AT TIME ZONE 'Africa/Algiers')::date = d) AS n FROM generate_series((now() AT TIME ZONE 'Africa/Algiers')::date - 6, (now() AT TIME ZONE 'Africa/Algiers')::date, interval '1 day') AS d ORDER BY d`)).rows
      const { s } = await engines()
      return {
        today: { messages, conversations, autoReplies, autoResolvedPct: conversations ? Math.round((100 * solved) / conversations) : 0, avgFirstReplySec: avg, needsHuman, pendingApprovals, aiCostUsd: cost },
        killSwitch: kill,
        platform: await platformHealth(deps.platform),
        engines: { primary: s.primary, primaryLabel: s.providers.find((p) => p.id === s.primary)?.label ?? s.primary, paidEnabled: s.paidEnabled },
        week: week.map((w) => ({ day: w.day, messages: w.n }))
      }
    }],
    ['GET', /^conversations$/, async (_a, _b, _p, q) => {
      const where: string[] = []
      const params: unknown[] = []
      const f = q.get('filter') ?? 'all'
      if (f === 'human') where.push('c.needs_human')
      if (f === 'claude') where.push('c.awaiting_claude_since IS NOT NULL')
      const ch = q.get('channel')
      if (ch && ['facebook', 'instagram', 'platform'].includes(ch)) where.push(`c.channel=$${params.push(ch)}`)
      const s = (q.get('q') ?? '').trim()
      if (s) where.push(`EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=c.id AND m.text ILIKE $${params.push(`%${s.slice(0, 80)}%`)})`)
      const rows = (await db.query(`${convSelect} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY c.updated_at DESC LIMIT 100`, params)).rows
      return { conversations: rows.map(convOut) }
    }],
    ['GET', /^conversations\/([0-9a-f-]{36})$/, async (_a, _b, [id]) => {
      const c = (await db.query(`${convSelect} WHERE c.id=$1`, [id])).rows[0]
      if (!c) throw new HttpError(404, 'not_found', 'محادثة غير موجودة')
      const msgs = (await db.query<any>(`SELECT id, author, text, created_at, provider, attachments FROM messages WHERE conversation_id=$1 ORDER BY created_at ASC LIMIT 300`, [id])).rows
      return { conversation: convOut(c), messages: msgs.map((m) => ({ id: m.id, author: m.author, text: m.text, at: new Date(m.created_at).toISOString(), provider: m.provider, hasAudio: audioOf(m.attachments) !== null })) }
    }],
    // تسجيل رسالة صوتية من مركز الاتصال: يُجلب من المنصة عند الطلب ولا يُخزَّن في Nova
    ['GET', /^conversations\/([0-9a-f-]{36})\/messages\/([0-9a-f-]{36})\/audio$/, async (_a, _b, [cid, mid]) => {
      const m = (await db.query<{ attachments: unknown }>(`SELECT attachments FROM messages WHERE id=$1 AND conversation_id=$2`, [mid, cid])).rows[0]
      const ref = m ? audioOf(m.attachments) : null
      if (!ref) throw new HttpError(404, 'not_found', 'لا تسجيل لهذه الرسالة')
      const a = await voicemailAudio(deps.platform, ref).catch(() => null)
      if (!a) throw new HttpError(502, 'platform', 'تعذّر جلب التسجيل من المنصة')
      return new RawBody(a.mime, a.bytes)
    }],
    ['POST', /^conversations\/([0-9a-f-]{36})\/reply$/, async (_a, b, [id]) => {
      const text = String(b.text ?? '').trim()
      if (!text || text.length > 2000) throw new HttpError(400, 'invalid', 'نص الرد فارغ أو طويل')
      await staffReply(db, id!, text, 'owner')
      await audit('reply', { conversationId: id })
      return { ok: true }
    }],
    ['POST', /^conversations\/([0-9a-f-]{36})\/pause$/, async (_a, b, [id]) => {
      await db.query(`UPDATE conversations SET auto_reply_paused=$2, updated_at=now() WHERE id=$1`, [id, Boolean(b.paused)])
      await audit(b.paused ? 'pause_conversation' : 'resume_conversation', { conversationId: id })
      return { ok: true }
    }],
    ['GET', /^approvals$/, async (_a, _b, _p, q) => {
      const pending = (q.get('status') ?? 'PENDING') === 'PENDING'
      const rows = (await db.query<any>(`SELECT * FROM approvals WHERE ${pending ? `status='PENDING'` : `status <> 'PENDING'`} ORDER BY created_at DESC LIMIT 100`)).rows
      return { approvals: rows.map((r) => ({ id: r.id, action: r.action, actionLabel: ACTION_AR[r.action as SensitiveAction] ?? r.action, reason: r.reason, conversationId: r.conversation_id, status: r.status, createdAt: new Date(r.created_at).toISOString(), decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null })) }
    }],
    ['POST', /^approvals\/([0-9a-f-]{36})\/decide$/, async (a, b, [id]) => {
      if (!a.reauthAt) throw new HttpError(403, 'reauth_required', 'تأكيد الهوية مطلوب')
      const decision = b.decision === 'APPROVED' ? 'APPROVED' : b.decision === 'REJECTED' ? 'REJECTED' : null
      if (!decision) throw new HttpError(400, 'invalid', 'قرار غير صالح')
      const r = await db.query(`UPDATE approvals SET status=$2, decided_by='owner', decided_at=now() WHERE id=$1 AND status='PENDING' RETURNING id`, [id, decision])
      if (!r.rows.length) throw new HttpError(409, 'already_decided', 'الطلب حُسم من قبل')
      await audit(`approval_${decision.toLowerCase()}`, { approvalId: id })
      return { ok: true }
    }],
    ['GET', /^engines$/, async () => (await engines()).view],
    ['PUT', /^engines$/, async (a, b) => {
      const { password: _pw, ...patch } = b ?? {}
      // تفعيل المدفوع أو اعتماد محرك مدفوع = عملية حساسة
      if ((patch.paidEnabled === true || (Array.isArray(patch.approvePaid) && patch.approvePaid.length)) && !a.reauthAt) throw new HttpError(403, 'reauth_required', 'تأكيد الهوية مطلوب')
      const { s } = await engines()
      try {
        const r = applyEngineSettings(s, patch as SettingsPatch, a)
        await setting('ai.engines', r.settings)
        for (const e of r.audit) await audit(e.action, e.details)
      } catch (e) {
        if (e instanceof AdminError) throw new HttpError(e.code === 'FORBIDDEN' ? 403 : e.code === 'REAUTH_REQUIRED' ? 403 : 400, e.code.toLowerCase(), e.message)
        throw e
      }
      return (await engines()).view
    }],
    ['POST', /^engines\/([a-z0-9_-]{2,32})\/test$/, async (a, _b, [id]) => {
      const { s } = await engines()
      return testConnection(s, id!, { keyFor: deps.engine.keyFor, fetchImpl: deps.engine.fetchImpl, ledger: deps.engine.ledger, claudeMcpLastSeenAt: await claudeMcpLastSeen(db) }, a)
    }],
    ['POST', /^killswitch$/, async (_a, b) => {
      await setting('kill_switch', Boolean(b.on))
      await audit(b.on ? 'kill_switch_on' : 'kill_switch_off', {})
      return { ok: true }
    }],
    ['GET', /^kb$/, async () => {
      const rows = (await db.query<any>(`SELECT d.id, d.title, d.kind, d.status, d.updated_at, (SELECT count(*)::int FROM kb_chunks c WHERE c.document_id=d.id) chunks FROM kb_documents d WHERE d.status <> 'archived' ORDER BY d.updated_at DESC LIMIT 500`)).rows
      return { documents: rows.map((r) => ({ id: r.id, title: r.title, kind: r.kind, status: r.status, chunks: r.chunks, updatedAt: new Date(r.updated_at).toISOString() })) }
    }],
    ['POST', /^kb$/, async (_a, b) => {
      const kinds = ['faq', 'policy', 'guide', 'lesson', 'url', 'file']
      if (!kinds.includes(b.kind) || typeof b.title !== 'string' || b.title.trim().length < 2) throw new HttpError(400, 'invalid', 'عنوان أو نوع غير صالح')
      if (b.kind === 'faq' && (typeof b.answer !== 'string' || b.answer.trim().length < 2)) throw new HttpError(400, 'invalid', 'الجواب مطلوب')
      const input: KbInput = { kind: b.kind, title: b.title.trim(), questions: typeof b.questions === 'string' ? b.questions.slice(0, 4000) : undefined, answer: typeof b.answer === 'string' ? b.answer.slice(0, 4000) : undefined, body: typeof b.body === 'string' ? b.body.slice(0, 200_000) : undefined, status: b.status === 'approved' ? 'approved' : 'draft', sourceName: typeof b.sourceName === 'string' ? b.sourceName.slice(0, 200) : undefined }
      const id = await addDocument(db, input, 'owner')
      await audit('kb_add', { id, title: input.title })
      return { ok: true, id }
    }],
    ['POST', /^kb\/upload$/, async (_a, b) => {
      const name = String(b.fileName ?? '').slice(0, 200)
      if (!fileTypeOf(name)) throw new HttpError(400, 'unsupported', 'الأنواع المقبولة: PDF، DOCX، TXT، Markdown، CSV')
      const data = Buffer.from(String(b.base64 ?? ''), 'base64')
      if (!data.length) throw new HttpError(400, 'empty', 'الملف فارغ')
      if (data.length > MAX_KB_FILE_BYTES) throw new HttpError(413, 'too_large', 'الملف أكبر من 15 ميغا')
      let text: string
      try {
        text = (await extractText(name, data)).replace(/\u0000/g, '').trim()
      } catch {
        throw new HttpError(400, 'unreadable', 'تعذّر قراءة النص من الملف')
      }
      if (text.length < 20) throw new HttpError(400, 'no_text', 'لم يُعثر على نص في الملف (هل هو صور ممسوحة؟)')
      const title = (typeof b.title === 'string' && b.title.trim()) || name.replace(/\.[^.]+$/, '')
      const id = await addDocument(db, { kind: 'file', title, body: text.slice(0, 500_000), status: b.status === 'draft' ? 'draft' : 'approved', sourceName: name }, 'owner')
      await audit('kb_upload', { id, name, chars: text.length })
      return { ok: true, id, chars: text.length }
    }],
    ['DELETE', /^kb\/([0-9a-f-]{36})$/, async (_a, _b, [id]) => {
      await db.query(`DELETE FROM kb_documents WHERE id=$1`, [id])
      await audit('kb_delete', { id })
      return { ok: true }
    }],
    ['GET', /^reports\/(daily|weekly)$/, async (_a, _b, [kind], q) => report(db, q.get('date') ?? undefined, kind === 'weekly' ? 7 : 1)],
    ['GET', /^audit$/, async () => {
      const a = (await db.query<any>(`SELECT actor, action, details, created_at FROM audit_log ORDER BY id DESC LIMIT 100`)).rows
      const m = (await db.query<any>(`SELECT tool, caller, provider_id, outcome, deny_reason, duration_ms, created_at FROM mcp_calls ORDER BY id DESC LIMIT 100`)).rows
      return { audit: a.map((r) => ({ ...r, created_at: new Date(r.created_at).toISOString() })), mcpCalls: m.map((r) => ({ ...r, created_at: new Date(r.created_at).toISOString() })) }
    }],
    ['GET', /^persona$/, async () => ({ persona: (await db.query<{ value: unknown }>(`SELECT value FROM settings WHERE key='persona'`)).rows[0]?.value ?? '' })],
    ['PUT', /^persona$/, async (_a, b) => {
      const p = String(b.persona ?? '').slice(0, 2000)
      await setting('persona', p)
      await audit('persona', { length: p.length })
      return { ok: true }
    }],
    ['GET', /^telegram$/, async () => {
      if (!deps.telegram) return { enabled: false }
      const stats = await deps.platform.call('telegram_stats', 'tg:admin', {}).catch((e) => ({ error: (e as Error).message }))
      return { enabled: true, stats, broadcasts: await broadcastsSummary(db) }
    }],
    ['POST', /^telegram\/broadcast$/, async (_a, b) => {
      if (!deps.telegram) throw new HttpError(409, 'disabled', 'بوت تليغرام غير مضبوط على الخادم')
      if (typeof b.text !== 'string' || b.text.trim().length < 2 || b.text.length > 4000) throw new HttpError(400, 'invalid', 'اكتب رسالة بين 2 و4000 حرف')
      const r = await createBroadcast({ db, platform: deps.platform }, { text: b.text, audience: b.audience === 'active' ? 'active' : 'all', by: 'owner' })
      await audit('telegram_broadcast', { id: r.id, total: r.total, audience: b.audience === 'active' ? 'active' : 'all' })
      return r
    }],
    ['POST', /^devices$/, async (_a, b) => {
      if (typeof b.apnsToken !== 'string' || !/^[0-9a-f]{32,200}$/i.test(b.apnsToken)) throw new HttpError(400, 'invalid', 'رمز غير صالح')
      const env = b.env === 'sandbox' ? 'sandbox' : 'production'
      await db.query(`INSERT INTO devices (apns_token, env) VALUES ($1,$2) ON CONFLICT (apns_token) DO UPDATE SET env=$2`, [b.apnsToken, env])
      return { ok: true }
    }]
  ]

  return async function handle(req: IncomingMessage, res: ServerResponse, url: URL, rawBody: string): Promise<boolean> {
    if (!url.pathname.startsWith('/admin/api/')) return false
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
      res.end(JSON.stringify(data))
    }
    const path = url.pathname.slice('/admin/api/'.length)
    let body: Record<string, any> = {}
    try {
      body = rawBody ? JSON.parse(rawBody) : {}
    } catch {
      return send(400, { error: 'bad_json', message: 'طلب غير صالح' }), true
    }
    try {
      if (!deps.ownerPassword || deps.ownerPassword.length < 8) throw new HttpError(503, 'disabled', 'الإدارة غير مفعّلة على الخادم')
      if (req.method === 'POST' && path === 'login') {
        if (locked()) throw new HttpError(429, 'locked', 'محاولات خاطئة كثيرة — انتظر 15 دقيقة')
        if (!passwordOk(body.password)) {
          failures.push(Date.now())
          throw new HttpError(401, 'bad_password', 'كلمة السر غير صحيحة')
        }
        const token = `nad_${randomBytes(30).toString('base64url')}`
        const expiresAt = new Date(Date.now() + SESSION_TTL)
        await db.query(`INSERT INTO admin_sessions (token_hash, expires_at) VALUES ($1,$2)`, [sha(token), expiresAt])
        await db.query(`DELETE FROM admin_sessions WHERE expires_at < now()`)
        await audit('login', {})
        return send(200, { token, expiresAt: expiresAt.toISOString() }), true
      }
      for (const [method, re, h] of routes) {
        const m = re.exec(path)
        if (m && req.method === method) {
          const a = await actor(req, body)
          const out = await h(a, body, m.slice(1), url.searchParams)
          if (out instanceof RawBody) {
            res.writeHead(200, { 'content-type': out.mime, 'content-length': String(out.bytes.length), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
            res.end(out.bytes)
            return true
          }
          return send(200, out), true
        }
      }
      throw new HttpError(404, 'not_found', 'غير موجود')
    } catch (e) {
      if (e instanceof HttpError) return send(e.status, { error: e.code, message: e.message }), true
      console.error('[admin]', (e as Error).message)
      return send(500, { error: 'internal', message: 'خطأ في الخادم' }), true
    }
  }
}

export { SENSITIVE_ACTIONS }
