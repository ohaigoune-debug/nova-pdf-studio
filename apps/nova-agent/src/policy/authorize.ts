/**
 * RBAC في الخادم: كل نداء أداة يمر من هنا قبل أن يصل إلى المنصة.
 * لا شيء مما يكتبه المستخدم أو النموذج يغيّر النتيجة — المدخلات هي سياق الخادم فقط.
 */
import { getTool, type Caller, type ToolDef } from './catalog.js'

/** منحة تحقق تصدرها المنصة بعد OTP داخل صفحتها، مربوطة بمحادثة واحدة وتلميذ واحد */
export interface VerificationGrant {
  grantId: string
  studentId: string
  conversationId: string
  expiresAt: Date
}

export interface CallContext {
  caller: Caller
  /** المحادثة التي يعمل فيها الروبوت (إلزامي لـ agent_auto) */
  conversationId?: string
  /** سياق تعليق عام: لا معطيات شخصية إطلاقًا */
  publicSurface?: boolean
  grant?: VerificationGrant | null
  now?: Date
}

export type AuthzDenyReason =
  | 'UNKNOWN_TOOL'
  | 'CALLER_NOT_ALLOWED'
  | 'NO_CONVERSATION'
  | 'NOT_VERIFIED'
  | 'GRANT_EXPIRED'
  | 'GRANT_OTHER_CONVERSATION'
  | 'PERSONAL_DATA_ON_PUBLIC_SURFACE'
  | 'INVALID_INPUT'

export type AuthzResult<T = unknown> =
  | { ok: true; tool: ToolDef; input: T; studentId: string | null }
  | { ok: false; reason: AuthzDenyReason; detail?: string }

export function authorize(name: string, rawInput: unknown, ctx: CallContext): AuthzResult {
  const tool = getTool(name)
  if (!tool) return { ok: false, reason: 'UNKNOWN_TOOL' }
  if (!tool.callers.includes(ctx.caller)) return { ok: false, reason: 'CALLER_NOT_ALLOWED' }

  if (ctx.publicSurface && tool.personal) return { ok: false, reason: 'PERSONAL_DATA_ON_PUBLIC_SURFACE' }

  let studentId: string | null = null
  if (ctx.caller === 'agent_auto') {
    if (!ctx.conversationId) return { ok: false, reason: 'NO_CONVERSATION' }
    if (tool.needsVerifiedStudent) {
      const g = ctx.grant
      if (!g) return { ok: false, reason: 'NOT_VERIFIED' }
      if (g.conversationId !== ctx.conversationId) return { ok: false, reason: 'GRANT_OTHER_CONVERSATION' }
      if (g.expiresAt.getTime() <= (ctx.now ?? new Date()).getTime()) return { ok: false, reason: 'GRANT_EXPIRED' }
      // التلميذ من المنحة فقط — مخطط المدخلات لا يقبل studentId أصلًا (strict)
      studentId = g.studentId
    }
  }

  const parsed = tool.input.safeParse(rawInput ?? {})
  if (!parsed.success) return { ok: false, reason: 'INVALID_INPUT', detail: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') }

  return { ok: true, tool, input: parsed.data, studentId }
}

/** نص الرفض للتلميذ — لا يكشف تفاصيل داخلية */
export const DENY_MESSAGE_AR: Record<AuthzDenyReason, string> = {
  UNKNOWN_TOOL: 'هذا الطلب غير متاح.',
  CALLER_NOT_ALLOWED: 'هذا الطلب غير متاح.',
  NO_CONVERSATION: 'هذا الطلب غير متاح.',
  NOT_VERIFIED: 'لحماية حسابك، نحتاج أولًا التأكد من هويتك عبر رابط آمن على منصة مدرسة.',
  GRANT_EXPIRED: 'انتهت صلاحية التحقق، سأرسل لك رابطًا جديدًا.',
  GRANT_OTHER_CONVERSATION: 'لحماية حسابك، نحتاج التحقق من جديد.',
  PERSONAL_DATA_ON_PUBLIC_SURFACE: 'راسلنا في الخاص لنساعدك في هذا 🙏',
  INVALID_INPUT: 'لم أفهم الطلب جيدًا، هل يمكنك التوضيح؟'
}
