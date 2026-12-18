/**
 * منفّذ الأدوات الفعلي خلف executeTool(): الأدوات المحلية (المحادثات، الدفعات، الموافقات، التقارير، التشخيص)
 * تُنفَّذ على قاعدة nova_agent، وأدوات بيانات المنصة تذهب إلى البوابة الموقّعة.
 * الصلاحيات حُسمت قبل الوصول إلى هنا (authorize)، والمخرجات تُنقّى بعده بمخطط zod.
 */
import type { Db } from '../db/index.js'
import { diagnoseLogin, diagnoseVideo, type LoginSymptom, type VideoSymptom } from '../kb/diagnose.js'
import type { CallContext } from '../policy/authorize.js'
import { hasPersonalData, redact } from '../policy/redact.js'
import type { PlatformClient } from '../platform/client.js'
import type { ToolBackend } from './executor.js'
import { notifyAdmin } from '../notify/apns.js'
import { archiveCurated, listCurated, rankCurated, upsertCurated, CuratedError } from '../kb/curated.js'
import { postContext, type PostLookup } from '../meta/posts.js'

type In = Record<string, any>

export const LOCAL_TOOLS = new Set([
  'diagnose_login_issue', 'diagnose_video_issue', 'escalate_to_human', 'request_admin_approval',
  'list_pending_messages', 'get_conversation_history', 'get_review_batch', 'send_social_reply', 'send_replies_batch', 'reply_to_comment', 'list_pending_comments', 'reply_comments_batch',
  'assign_conversation', 'pause_auto_reply', 'resume_auto_reply', 'get_knowledge_base', 'update_knowledge_base',
  'get_daily_report', 'get_weekly_report', 'get_common_questions', 'get_unresolved_issues', 'get_sales_statistics', 'get_agent_performance', 'get_pending_approvals'
])

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString())
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export class ToolError extends Error {}

/** ما يقوله الخادم لـ Claude مع كل دفعة: الجواب من قاعدة المعرفة المعتمدة وحدها */
export const KB_ONLY_RULE =
  'أجب التلاميذ من قاعدة المعرفة المعتمدة وحدها (knowledge / get_knowledge_base)، وبالأسعار من get_course_price أو get_current_offers فقط. كيّف الجواب بلغة التلميذ واختصره دون أن تضيف معلومة ليست فيه. ما لا تجد جوابه فيها لا تجب عنه من عندك: escalate=true بملاحظة داخلية تذكر السؤال. لا روابط للدورات أو الدفع، ولا تخفيض.'

/** ما يقوله الخادم لـ Claude مع كل دفعة تعليقات: الرد علني، قصير، ومن المعتمد وحده */
export const COMMENT_RULE =
  'هذه ردود علنية يراها الجميع تحت المنشور. اكتب جملة أو جملتين بلغة صاحب التعليق وبنبرة ودّية طبيعية، ونوّع الصياغة ولا تكرّر الرد نفسه تحت المنشور الواحد. المعلومة من قاعدة المعرفة المعتمدة وحدها (get_knowledge_base) والسعر من get_current_offers أو get_course_price فقط؛ وما لا جواب له فيها skip=true ولا تخمّن. لا معطيات شخصية ولا روابط ولا تخفيض ولا وعد بتفعيل أو استرجاع. ما يخص حسابًا أو دفعًا أو طلبية بعينها: ادعُ صاحبه لمراسلة الصفحة في الخاص. لا تشرح الدروس في التعليقات. الشكر والدعاء والتشجيع: ردّ قصير دافئ. الإساءة والسبام والإعلانات والتعليق الذي لا يحوي إلا إشارة إلى صديق: skip=true. تعليق تحت ردّنا (underOurReply) لا يُجاب إلا إذا حمل سؤالًا جديدًا.'

/** لماذا لا يصلح هذا النص ردًّا علنيًا؟ null = يصلح */
export function publicReplyProblem(text: string): string | null {
  if (hasPersonalData(text)) return 'PERSONAL_DATA_IN_PUBLIC_REPLY'
  if (/https?:\/\/|\bwww\./i.test(text)) return 'LINK_IN_PUBLIC_REPLY'
  if (looksLikeInternalNote(text)) return 'INTERNAL_NOTE_NOT_SENT'
  return null
}

/** يضع الرد العلني في صندوق الإرسال (مرة واحدة لكل تعليق) ويعلّم التعليق «في الإرسال» */
async function queueCommentReply(db: Db, commentId: string, text: string, actor: string): Promise<string> {
  const key = `comment:${commentId}`
  await db.query(`INSERT INTO outbox (idempotency_key, kind, payload) VALUES ($1,'comment_reply',$2) ON CONFLICT (idempotency_key) DO NOTHING`, [key, JSON.stringify({ commentId, text, actor })])
  await db.query(`UPDATE comments SET status='queued', reply_text=$2, reply_by=$3, handled_at=now() WHERE external_comment_id=$1 AND status='new'`, [commentId, text, actor])
  return key
}

async function conversationChannel(db: Db, id: string): Promise<string | undefined> {
  const r = await db.query<{ channel: string }>('SELECT channel FROM conversations WHERE id=$1', [id])
  return r.rows[0]?.channel
}

/**
 * ملاحظة داخلية مكتوبة للمدير (بضمير الغائب عن الزبون، أو تذكر الأدوات/المدير/التحويل)؟
 * هذه لا تُرسل إلى الزبون أبدًا مهما كان المسار (حادثة 17 ديسمبر 2026: ملاحظات الإشراف وصلت للزبائن كـ«رد يدوي»).
 */
const INTERNAL_NOTE_PATTERNS: RegExp[] = [
  /(يحتاج|تحتاج|يتطلب)\s+(إلى\s+)?(رد|ردّ|جواب|قرار|مراجعة|تدخل|تدخّل)\s+(ال)?(مدير|بشري|بشرية|إدارة)/,
  /(يحتاج|تحتاج)\s+مراجعة\s+بشرية/,
  /القرار\s+للمدير/,
  /(في|من|عن)\s+الأدوات/,
  /لا\s+(توجد\s+)?معلومة\s+(عنه\s+|عنها\s+)?(في|من)\s+الأدوات/,
  /حوّلها\s+Claude|حولها\s+Claude/,
  /غير\s+متحق[َّ]*ق\s+منه/,
  /\b(Claude|MCP|escalate|get_[a-z_]+|send_[a-z_]+)\b/i,
  /^\s*[«"]?(ال)?(تلميذ|تلميذة|زبون|زبونة|طالب|طالبة|شخص|ولي|متابع|مستخدم)[^.؟!\n]{0,80}?(يسأل|تسأل|يطلب|تطلب|أرسل|أرسلت|أكّد|أكد|أكدت|مهتم|مهتمة|يقدّم|يقدم|يريد|تريد|يشتكي|تشتكي|يستفسر|تستفسر)/
]

export function looksLikeInternalNote(text: string): boolean {
  return INTERNAL_NOTE_PATTERNS.some((re) => re.test(text))
}

/** السطر المحايد الوحيد الذي قد يراه الزبون عند التحويل (ثابت في الخادم، لا يكتبه النموذج) */
export const ESCALATION_HOLDING_LINE = 'شكرًا على رسالتك 🌷 وصلنا سؤالك وسنردّ عليك في أقرب وقت إن شاء الله.'

/** يُرسل السطر المحايد مرة واحدة على الأكثر كل 12 ساعة في المحادثة، ولا يُرسل في المكالمات/الرسائل الصوتية */
async function sendHoldingLine(db: Db, conversationId: string, actor: string): Promise<boolean> {
  const conv = (await db.query<{ channel: string; page_id: string }>('SELECT channel, page_id FROM conversations WHERE id=$1', [conversationId])).rows[0]
  if (!conv) return false
  if (conv.channel === 'platform' && conv.page_id !== 'ticket') return false
  const recent = await db.query(`SELECT 1 FROM messages WHERE conversation_id=$1 AND direction='out' AND text=$2 AND created_at > now() - interval '12 hours' LIMIT 1`, [conversationId, ESCALATION_HOLDING_LINE])
  if (recent.rows.length) return false
  await staffReply(db, conversationId, ESCALATION_HOLDING_LINE, actor)
  return true
}

/** ردّ موظف (أو Claude كمشرف): يُحفظ، يدخل صندوق الإرسال، ويُسكت الرد الآلي في المحادثة */
export async function staffReply(db: Db, conversationId: string, text: string, actor: string) {
  const conv = await db.query<{ id: string; channel: string; page_id: string }>('SELECT id, channel, page_id FROM conversations WHERE id=$1', [conversationId])
  if (!conv.rows[0]) throw new ToolError('NOT_FOUND')
  // تذاكر المنصة يرد عليها Claude كمشرف (قرار المالك 16 ديسمبر)؛ المكالمات والرسائل الصوتية تبقى للمدير وحده
  if (conv.rows[0].channel === 'platform' && conv.rows[0].page_id !== 'ticket' && actor !== 'owner') throw new ToolError('OWNER_ONLY')
  // لا يخرج إلى الزبون نص يشبه ملاحظة داخلية إلا إذا كتبه المدير نفسه من التطبيق
  if (actor !== 'owner' && looksLikeInternalNote(text)) throw new ToolError('INTERNAL_NOTE_NOT_SENT')
  const key = `staff:${conversationId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`
  const m = await db.query<{ id: string }>(`INSERT INTO messages (conversation_id, direction, author, idempotency_key, text) VALUES ($1,'out','staff',$2,$3) RETURNING id`, [conversationId, key, text])
  await db.query(`INSERT INTO outbox (idempotency_key, conversation_id, kind, payload) VALUES ($1,$2,'message',$3)`, [key, conversationId, JSON.stringify({ text, actor })])
  // ردّ Claude (عبر MCP) لا يُسكت الرد الآلي؛ وحده ردّ المدير من التطبيق (owner) يُعدّ تدخّلًا بشريًا
  const human = actor === 'owner'
  await db.query(`UPDATE conversations SET human_took_over_at=${human ? 'now()' : 'human_took_over_at'}, needs_human=false, needs_human_reason=NULL, awaiting_claude_since=NULL, draft_text=NULL, draft_provider=NULL, draft_at=NULL, status='open', updated_at=now() WHERE id=$1`, [conversationId])
  return m.rows[0]!.id
}

export async function escalate(db: Db, conversationId: string, reason: string) {
  await db.query(`UPDATE conversations SET needs_human=true, needs_human_reason=$2, status='waiting_human', awaiting_claude_since=NULL, updated_at=now() WHERE id=$1`, [conversationId, reason.slice(0, 500)])
  void notifyAdmin({ kind: reason.startsWith('طلب موافقة') ? 'approval' : 'human', title: reason.startsWith('طلب موافقة') ? 'طلب موافقة جديد' : 'محادثة تحتاج تدخلك', body: reason.slice(0, 120), dedupeKey: `conv:${conversationId}` }).catch(() => {})
}

function dayRange(dateStr: string | undefined, days: number) {
  // يوم الجزائر (UTC+1)
  const base = dateStr ? new Date(`${dateStr}T00:00:00+01:00`) : new Date(new Date(Date.now() + 3_600_000).toISOString().slice(0, 10) + 'T00:00:00+01:00')
  const to = new Date(base.getTime() + 86_400_000)
  const from = new Date(to.getTime() - days * 86_400_000)
  return { from, to }
}

export async function report(db: Db, dateStr: string | undefined, days: number) {
  const { from, to } = dayRange(dateStr, days)
  const q = async <T,>(sql: string) => (await db.query<T>(sql, [from, to])).rows
  const [c] = await q<{ n: number }>(`SELECT count(DISTINCT conversation_id)::int n FROM messages WHERE direction='in' AND created_at >= $1 AND created_at < $2`)
  const [bot] = await q<{ n: number }>(`SELECT count(DISTINCT conversation_id)::int n FROM messages WHERE author='bot' AND created_at >= $1 AND created_at < $2`)
  const top = await q<{ t: string; n: number }>(`SELECT lower(trim(text)) t, count(*)::int n FROM messages WHERE direction='in' AND text IS NOT NULL AND length(text) > 3 AND created_at >= $1 AND created_at < $2 GROUP BY 1 ORDER BY 2 DESC LIMIT 10`)
  const [stuck] = await q<{ n: number }>(`SELECT count(*)::int n FROM conversations WHERE needs_human AND updated_at < $2 AND $1::timestamptz IS NOT NULL`)
  const [cost] = await db.query<{ c: string }>(`SELECT coalesce(sum(cost_usd),0)::text c FROM ai_usage WHERE day >= ($1::timestamptz AT TIME ZONE 'Africa/Algiers')::date AND day < ($2::timestamptz AT TIME ZONE 'Africa/Algiers')::date`, [from, to]).then((r) => r.rows)
  const tech = await q<{ r: string; n: number }>(`SELECT needs_human_reason r, count(*)::int n FROM conversations WHERE needs_human_reason IS NOT NULL AND updated_at >= $1 AND updated_at < $2 GROUP BY 1 ORDER BY 2 DESC LIMIT 5`)
  const conversations = c?.n ?? 0
  return {
    conversations,
    autoResolvedPct: conversations ? Math.round((100 * (bot?.n ?? 0)) / conversations) : 0,
    topQuestions: top.map((x) => redact(x.t).slice(0, 120)),
    techIssues: tech.map((x) => `${x.r} (${x.n})`),
    topCourses: [],
    stuck: stuck?.n ?? 0,
    aiCostUsd: Number(cost?.c ?? 0),
    kbSuggestions: top.filter((x) => x.n >= 3).map((x) => `أضف إجابة معتمدة لـ: ${redact(x.t).slice(0, 80)}`)
  }
}

export function makeBackend(db: Db, platform: PlatformClient, opts: { actorLabel?: (ctx: CallContext) => string; postInfo?: PostLookup } = {}): ToolBackend {
  const actorOf = (ctx: CallContext) => opts.actorLabel?.(ctx) ?? ctx.caller
  return {
    async call(tool: string, input: unknown, meta: { studentId: string | null; ctx: CallContext }) {
      const i = (input ?? {}) as In
      const ctx = meta.ctx
      if (!LOCAL_TOOLS.has(tool)) {
        // أداة منصة: المرجع = معرّف المحادثة؛ المنصة تتحقق من المنحة بنفسها
        const ref = ctx.conversationId ?? 'staff'
        const channel = ctx.conversationId ? await conversationChannel(db, ctx.conversationId) : undefined
        return platform.call(tool, ref, i, channel)
      }
      switch (tool) {
        case 'diagnose_login_issue':
          return diagnoseLogin(i.symptom as LoginSymptom)
        case 'diagnose_video_issue':
          return diagnoseVideo(i.platform, i.symptom as VideoSymptom)
        case 'escalate_to_human': {
          if (!ctx.conversationId) throw new ToolError('NO_CONVERSATION')
          await escalate(db, ctx.conversationId, String(i.reason))
          return { ok: true }
        }
        case 'request_admin_approval': {
          const conv = ctx.conversationId && UUID.test(ctx.conversationId) ? ctx.conversationId : null
          const r = await db.query<{ id: string }>(`INSERT INTO approvals (conversation_id, action, reason, details, requested_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [conv, i.action, redact(String(i.reason)), JSON.stringify(i.details ?? {}), actorOf(ctx)])
          if (conv) await escalate(db, conv, `طلب موافقة: ${i.action}`)
          return { approvalId: r.rows[0]!.id, status: 'PENDING' }
        }
        case 'list_pending_messages': {
          const rows = (
            await db.query<{ id: string; channel: string; last_text: string | null; since: Date; needs_human: boolean; draft_text: string | null }>(
              `SELECT c.id, c.channel, c.needs_human, c.draft_text, coalesce(c.awaiting_claude_since, c.last_user_message_at, c.updated_at) since,
                 (SELECT text FROM messages m WHERE m.conversation_id=c.id AND m.direction='in' ORDER BY created_at DESC LIMIT 1) last_text
               FROM conversations c WHERE (c.needs_human OR c.awaiting_claude_since IS NOT NULL) AND ($1::text IS NULL OR c.channel=$1)
               ORDER BY since ASC LIMIT $2`,
              [i.channel ?? null, i.limit ?? 30]
            )
          ).rows
          return { conversations: rows.map((r) => ({ id: r.id, channel: r.channel, lastText: redact(r.last_text ?? '(مرفق)'), waitingSince: iso(r.since), needsHuman: r.needs_human, ...(r.draft_text ? { localDraft: r.draft_text } : {}) })) }
        }
        case 'get_conversation_history': {
          const rows = (await db.query<{ author: string; text: string | null; created_at: Date }>(`SELECT author, text, created_at FROM (SELECT * FROM messages WHERE conversation_id=$1 ORDER BY created_at DESC LIMIT $2) x ORDER BY created_at ASC`, [i.conversationId, i.limit ?? 50])).rows
          return { messages: rows.map((r) => ({ from: r.author, text: redact(r.text ?? '(مرفق)'), at: iso(r.created_at) })) }
        }
        case 'get_review_batch': {
          const convs = (
            await db.query<{ id: string; channel: string; since: Date; draft_text: string | null; draft_provider: string | null }>(
              `SELECT id, channel, draft_text, draft_provider, coalesce(awaiting_claude_since, last_user_message_at, updated_at) since FROM conversations
               WHERE (awaiting_claude_since IS NOT NULL
                      OR (needs_human AND coalesce(needs_human_reason,'') NOT LIKE 'حوّلها Claude%' AND coalesce(needs_human_reason,'') NOT LIKE 'طلب موافقة%'))
                 AND (channel <> 'platform' OR page_id = 'ticket')
               ORDER BY since ASC LIMIT $1`,
              [i.limit ?? 40]
            )
          ).rows
          const out = []
          const kb = await listCurated(db)
          for (const c of convs) {
            const msgs = (await db.query<{ author: string; text: string | null }>(`SELECT author, text FROM (SELECT * FROM messages WHERE conversation_id=$1 ORDER BY created_at DESC LIMIT $2) x ORDER BY created_at ASC`, [c.id, i.historyPerConversation ?? 4])).rows
            let verified = false
            let studentSummary: string | null = null
            try {
              verified = (await platform.grantStatus(c.id)).verified
              if (verified) {
                const sub = (await platform.call('get_student_subscription', c.id, {})) as { status?: string; endsAt?: string | null }
                const prof = (await platform.call('get_student_profile', c.id, {})) as { firstName?: string; stream?: string | null }
                studentSummary = `${prof.firstName ?? ''} — ${prof.stream ?? 'شعبة غير محددة'} — الاشتراك: ${sub.status ?? '؟'}${sub.endsAt ? ` حتى ${sub.endsAt.slice(0, 10)}` : ''}`
              }
            } catch {
              // المنصة غير متاحة: نعرض المحادثة دون ملخص بدل إسقاطها
            }
            // المداخل المعتمدة الأقرب لآخر رسائل التلميذ (الكاملة في get_knowledge_base)
            const userText = msgs.filter((m) => m.author === 'user' && m.text).slice(-2).map((m) => m.text).join('\n')
            const knowledge = rankCurated(kb, userText, 3).map((e) => ({ slug: e.slug, topic: e.topic, title: e.title, kind: e.kind, answer: e.answer, notes: e.notes }))
            out.push({ id: c.id, channel: c.channel, waitingSince: iso(c.since), verified, studentSummary, messages: msgs.map((m) => ({ from: m.author, text: redact(m.text ?? '(مرفق)') })), knowledge, ...(c.draft_text ? { localDraft: { text: c.draft_text, by: c.draft_provider, note: 'مسودة النموذج المحلي — لم تُرسل. أرسلها كما هي أو صحّحها.' } } : {}) })
          }
          return { rule: KB_ONLY_RULE, conversations: out }
        }
        case 'get_knowledge_base': {
          const all = await listCurated(db, { topic: i.topic })
          const topics = [...new Set((await listCurated(db)).map((e) => e.topic))]
          const entries = i.query ? rankCurated(all, String(i.query), i.limit ?? 100, 0.15) : all.slice(0, i.limit ?? 100)
          return { rule: KB_ONLY_RULE, topics, entries }
        }
        case 'update_knowledge_base': {
          if (ctx.caller !== 'admin') throw new ToolError('ADMIN_ONLY')
          try {
            const r = await upsertCurated(db, i.entries ?? [], actorOf(ctx))
            let archived = 0
            for (const slug of (i.archive ?? []) as string[]) if (await archiveCurated(db, slug, actorOf(ctx))) archived++
            await db.query(`INSERT INTO audit_log (actor, action, details) VALUES ($1,$2,$3)`, [actorOf(ctx), tool, JSON.stringify({ slugs: (i.entries ?? []).map((e: { slug: string }) => e.slug), archive: i.archive ?? [] })])
            return { ...r, archived }
          } catch (e) {
            if (e instanceof CuratedError) throw new ToolError(e.message)
            throw e
          }
        }
        case 'send_social_reply':
          return { messageId: await staffReply(db, i.conversationId, String(i.text), actorOf(ctx)) }
        case 'send_replies_batch': {
          let sent = 0
          let escalated = 0
          const failed: string[] = []
          for (const r of i.replies as { conversationId: string; text?: string; escalate?: boolean }[]) {
            try {
              if (!r.text && !r.escalate) {
                failed.push(r.conversationId)
                continue
              }
              // تحويل: النص ملاحظة داخلية للمدير (تظهر في التطبيق كسبب التحويل) ولا تُرسل للزبون أبدًا؛
              // الزبون يتلقى فقط السطر المحايد الثابت ESCALATION_HOLDING_LINE (مرة كل 12 ساعة على الأكثر).
              // ونص بلا تحويل يشبه ملاحظة داخلية يُعامل كتحويل بدل إرساله.
              const asNote = r.escalate || (r.text ? looksLikeInternalNote(r.text) : false)
              if (asNote) {
                const note = r.text ? `حوّلها Claude للمدير: ${redact(r.text)}` : 'حوّلها Claude للمدير'
                try {
                  if (await sendHoldingLine(db, r.conversationId, actorOf(ctx))) sent++
                } catch {
                  // السطر المحايد اختياري: فشله لا يُسقط التحويل
                }
                // بعد السطر المحايد (staffReply يمسح علامة التحويل)
                await escalate(db, r.conversationId, note)
                escalated++
              } else if (r.text) {
                await staffReply(db, r.conversationId, r.text, actorOf(ctx))
                sent++
              }
            } catch {
              failed.push(r.conversationId)
            }
          }
          return { sent, escalated, failed }
        }
        case 'reply_to_comment': {
          if (hasPersonalData(String(i.text))) throw new ToolError('PERSONAL_DATA_IN_PUBLIC_REPLY')
          return { replyId: await queueCommentReply(db, String(i.commentId), String(i.text), actorOf(ctx)) }
        }
        case 'list_pending_comments': {
          const args = [String(i.sinceHours ?? 48), i.channel ?? null]
          const where = `c.status='new' AND c.created_at > now() - ($1 || ' hours')::interval AND ($2::text IS NULL OR c.channel=$2)`
          const pending = (await db.query<{ n: number }>(`SELECT count(*)::int n FROM comments c WHERE ${where}`, args)).rows[0]?.n ?? 0
          const rows = (
            await db.query<{ id: string; channel: 'facebook' | 'instagram'; page_id: string; post_id: string | null; parent_id: string | null; from_name: string | null; text: string; at: Date; under_ours: boolean }>(
              `SELECT c.external_comment_id id, c.channel, c.page_id, c.post_id, c.parent_id, c.from_name, c.text, coalesce(c.commented_at, c.created_at) at,
                 (c.parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM comments p WHERE p.reply_external_id = c.parent_id)) under_ours
               FROM comments c WHERE ${where} ORDER BY c.created_at ASC LIMIT $3`,
              [...args, i.limit ?? 40]
            )
          ).rows
          const pages = (await db.query<{ page_id: string; page_name: string | null; ig_user_id: string | null }>(`SELECT page_id, page_name, ig_user_id FROM page_tokens`)).rows
          const accountOf = (channel: string, owner: string) => pages.find((p) => (channel === 'instagram' ? p.ig_user_id : p.page_id) === owner)?.page_name ?? null
          // نص المنشور: من الذاكرة المؤقتة، وجلب محدود من Graph في النداء الواحد حتى لا يطول
          const posts = new Map<string, string | null>()
          let fetches = 0
          for (const r of rows) {
            if (!r.post_id || posts.has(r.post_id)) continue
            const { info, fetched } = await postContext(db, opts.postInfo, r.channel, r.page_id, r.post_id, fetches < 6)
            if (fetched) fetches++
            posts.set(r.post_id, info?.text ? redact(info.text).replace(/\s+/g, ' ').trim().slice(0, 400) : null)
          }
          return {
            rule: COMMENT_RULE,
            pending,
            comments: rows.map((r) => ({
              commentId: r.id,
              channel: r.channel,
              account: accountOf(r.channel, r.page_id),
              postId: r.post_id,
              postText: r.post_id ? (posts.get(r.post_id) ?? null) : null,
              isReply: Boolean(r.parent_id),
              underOurReply: r.under_ours,
              from: r.from_name ? redact(r.from_name).trim().split(/\s+/)[0]!.slice(0, 40) || null : null,
              text: redact(r.text).slice(0, 500) || '(بلا نص)',
              at: iso(r.at)
            }))
          }
        }
        case 'reply_comments_batch': {
          let queued = 0
          let skipped = 0
          const failed: { commentId: string; error: string }[] = []
          for (const r of i.replies as { commentId: string; text?: string; skip?: boolean; reason?: string }[]) {
            const id = String(r.commentId)
            try {
              const row = (await db.query<{ status: string }>(`SELECT status FROM comments WHERE external_comment_id=$1`, [id])).rows[0]
              if (!row) {
                failed.push({ commentId: id, error: 'NOT_FOUND' })
                continue
              }
              if (row.status !== 'new') {
                failed.push({ commentId: id, error: 'ALREADY_HANDLED' })
                continue
              }
              if (r.skip) {
                await db.query(`UPDATE comments SET status='skipped', skip_reason=$2, reply_by=$3, handled_at=now() WHERE external_comment_id=$1 AND status='new'`, [id, r.reason ? redact(r.reason).slice(0, 200) : null, actorOf(ctx)])
                skipped++
                continue
              }
              const text = String(r.text ?? '').trim()
              const problem = text ? publicReplyProblem(text) : 'NO_TEXT'
              if (problem) {
                failed.push({ commentId: id, error: problem })
                continue
              }
              await queueCommentReply(db, id, text, actorOf(ctx))
              queued++
            } catch {
              failed.push({ commentId: id, error: 'FAILED' })
            }
          }
          return { queued, skipped, failed }
        }
        case 'assign_conversation':
          await db.query(`UPDATE conversations SET assigned_staff=$2, updated_at=now() WHERE id=$1`, [i.conversationId, i.staffId])
          return { ok: true }
        case 'pause_auto_reply':
        case 'resume_auto_reply': {
          const pause = tool === 'pause_auto_reply'
          if (i.scope === 'all') {
            if (ctx.caller !== 'admin') throw new ToolError('ADMIN_ONLY')
            await db.query(`INSERT INTO settings (key, value, updated_by) VALUES ('kill_switch', $1, $2) ON CONFLICT (key) DO UPDATE SET value=$1, updated_by=$2, updated_at=now()`, [JSON.stringify(pause), actorOf(ctx)])
          } else {
            if (!i.conversationId) throw new ToolError('NO_CONVERSATION')
            await db.query(`UPDATE conversations SET auto_reply_paused=$2, updated_at=now() WHERE id=$1`, [i.conversationId, pause])
          }
          await db.query(`INSERT INTO audit_log (actor, action, details) VALUES ($1,$2,$3)`, [actorOf(ctx), tool, JSON.stringify(i)])
          return { ok: true }
        }
        case 'get_daily_report':
          return report(db, i.date, 1)
        case 'get_weekly_report':
          return report(db, i.date, 7)
        case 'get_common_questions': {
          const rows = (await db.query<{ t: string; n: number }>(`SELECT lower(trim(text)) t, count(*)::int n FROM messages WHERE direction='in' AND text IS NOT NULL AND created_at > now() - ($1 || ' days')::interval GROUP BY 1 ORDER BY 2 DESC LIMIT 20`, [String(i.days ?? 7)])).rows
          return { items: rows.map((r) => ({ question: redact(r.t).slice(0, 160), count: r.n })) }
        }
        case 'get_unresolved_issues': {
          const rows = (await db.query<{ id: string; reason: string | null; since: Date }>(`SELECT id, needs_human_reason reason, updated_at since FROM conversations WHERE needs_human ORDER BY updated_at ASC LIMIT 50`)).rows
          return { items: rows.map((r) => ({ id: r.id, kind: r.reason ?? 'needs_human', since: iso(r.since) })) }
        }
        case 'get_sales_statistics':
          return { leads: 0, attributedOrders: 0, attributionNote: 'النسبة إلى المحادثات غير مفعّلة بعد: تحتاج ربط رابط الطلب بمعرّف المحادثة (المرحلة 4).' }
        case 'get_agent_performance': {
          const rows = (await db.query<{ provider: string; c: string }>(`SELECT provider, sum(cost_usd)::text c FROM ai_usage WHERE day > (now() AT TIME ZONE 'Africa/Algiers')::date - $1::int GROUP BY 1`, [i.days ?? 7])).rows
          const [rt] = (await db.query<{ s: number | null }>(`SELECT avg(extract(epoch FROM (o.created_at - m.created_at)))::float s FROM messages m JOIN LATERAL (SELECT created_at FROM messages o WHERE o.conversation_id=m.conversation_id AND o.direction='out' AND o.created_at > m.created_at ORDER BY created_at LIMIT 1) o ON true WHERE m.direction='in' AND m.created_at > now() - ($1 || ' days')::interval`, [String(i.days ?? 7)])).rows
          const [res] = (await db.query<{ p: number | null }>(`SELECT (100.0 * count(*) FILTER (WHERE NOT needs_human) / nullif(count(*),0))::float p FROM conversations WHERE updated_at > now() - ($1 || ' days')::interval`, [String(i.days ?? 7)])).rows
          return { avgFirstReplySec: Math.round(rt?.s ?? 0), resolvedPct: Math.round(res?.p ?? 0), costByTier: Object.fromEntries(rows.map((r) => [r.provider, Number(r.c)])) }
        }
        case 'get_pending_approvals': {
          const rows = (await db.query<{ id: string; action: string; reason: string; created_at: Date }>(`SELECT id, action, reason, created_at FROM approvals WHERE status='PENDING' ORDER BY created_at ASC LIMIT 100`)).rows
          return { approvals: rows.map((r) => ({ id: r.id, action: r.action, reason: r.reason, createdAt: iso(r.created_at) })) }
        }
      }
      throw new ToolError('UNKNOWN_TOOL')
    }
  }
}

/** سجل نداءات MCP في القاعدة */
export function dbCallLogger(db: Db) {
  return {
    async log(e: { tool: string; caller: string; conversationId: string | null; providerId: string | null; outcome: string; denyReason: string | null; inputRedacted: string; durationMs: number }) {
      await db.query(`INSERT INTO mcp_calls (tool, caller, conversation_id, provider_id, input_redacted, outcome, deny_reason, duration_ms) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [e.tool, e.caller, e.conversationId, e.providerId, e.inputRedacted, e.outcome, e.denyReason, e.durationMs])
    }
  }
}
