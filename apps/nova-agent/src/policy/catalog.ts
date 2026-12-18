/**
 * سجل أدوات Nova Agent — المصدر الوحيد للحقيقة (MCP_TOOLS.md يُكتب منه).
 *
 * كل أداة لها: مخطط مدخلات ومخرجات (zod)، وتصنيف وصول، ومن يحق له استدعاؤها.
 * العمليات الحساسة (تفعيل، تمديد، سعر، تخفيض، إلغاء، استرجاع، حذف، تعديل نتائج/دفع/صلاحيات)
 * **ليست أدوات هنا إطلاقًا** — النموذج لا يملك إلا `request_admin_approval`.
 */
import { z } from 'zod'

/** من يستدعي: الروبوت الآلي في محادثة، موظف الدعم، المدير */
export const CALLERS = ['agent_auto', 'staff', 'admin'] as const
export type Caller = (typeof CALLERS)[number]

/**
 * read          — قراءة فقط
 * safe_write    — كتابة غير مالية وقابلة للتراجع (تذكرة، رد، إيقاف الرد الآلي)
 * approval_only — لا تنفّذ شيئًا: تنشئ طلب موافقة إدارية
 */
export type Access = 'read' | 'safe_write' | 'approval_only'

export type ToolCategory = 'student' | 'sales' | 'orders' | 'support' | 'social' | 'admin'

export interface ToolDef<I extends z.ZodTypeAny = z.ZodTypeAny, O extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string
  category: ToolCategory
  description: string
  access: Access
  callers: readonly Caller[]
  /** تحتاج منحة تحقق صالحة لتلميذ هذه المحادثة (للروبوت) */
  needsVerifiedStudent: boolean
  /** نتيجتها قد تحوي معطيات شخصية: ممنوعة تمامًا في سياق تعليق عام */
  personal: boolean
  input: I
  output: O
}

const studentRef = z.object({}).strict() // الروبوت لا يمرر معرّف تلميذ: يؤخذ من المنحة
const iso = z.string().datetime()
const maskedPhone = z.string().regex(/^0\d•+\d{3}$/)

const subscription = z.object({
  status: z.enum(['ACTIVE', 'EXPIRED', 'PENDING_ACTIVATION', 'NONE']),
  plan: z.string().nullable(),
  startsAt: iso.nullable(),
  endsAt: iso.nullable()
})
const course = z.object({ id: z.string().uuid(), title: z.string(), progressPct: z.number().min(0).max(100).nullable() })
const lesson = z.object({ id: z.string().uuid(), title: z.string(), courseId: z.string().uuid() })
const order = z.object({
  id: z.string().uuid(),
  ref: z.string(),
  status: z.string(),
  paymentStatus: z.enum(['PAID', 'COD_PENDING', 'COD_COLLECTED', 'FAILED', 'REFUNDED', 'UNKNOWN']),
  deliveryStatus: z.string().nullable(),
  trackingRef: z.string().nullable(),
  createdAt: iso
})
const price = z.object({ productId: z.string(), label: z.string(), amountDzd: z.number().int().nonnegative(), includesBook: z.boolean(), source: z.literal('live') })
const ticket = z.object({ id: z.string().uuid(), status: z.string(), kind: z.string(), subject: z.string(), lastMessageAt: iso })
const ok = z.object({ ok: z.literal(true) })

const SENSITIVE_ACTIONS = ['ACTIVATE_SUBSCRIPTION', 'EXTEND_SUBSCRIPTION', 'CHANGE_PRICE', 'GRANT_DISCOUNT', 'CANCEL_ORDER', 'REFUND', 'DELETE_ACCOUNT', 'EDIT_EXAM_RESULT', 'CHANGE_PAYMENT_DATA', 'CHANGE_USER_ROLE'] as const
export type SensitiveAction = (typeof SENSITIVE_ACTIONS)[number]
export { SENSITIVE_ACTIONS }

const ALL: readonly Caller[] = ['agent_auto', 'staff', 'admin']
const STAFF: readonly Caller[] = ['staff', 'admin']
const ADMIN: readonly Caller[] = ['admin']

function t<I extends z.ZodTypeAny, O extends z.ZodTypeAny>(d: ToolDef<I, O>): ToolDef<I, O> {
  return d
}

export const TOOLS = [
  // ── التلاميذ ──
  t({ name: 'verify_student_identity', category: 'student', access: 'safe_write', callers: ALL, needsVerifiedStudent: false, personal: false,
    description: 'ينشئ رابط تحقق آمنًا على madrasadz.com (تسجيل دخول + OTP داخل المنصة) ويربط نتيجته بهذه المحادثة. لا يُطلب الرمز في الدردشة أبدًا.',
    input: z.object({}).strict(), output: z.object({ verifyUrl: z.string().url(), expiresAt: iso }) }),
  t({ name: 'get_student_profile', category: 'student', access: 'read', callers: ALL, needsVerifiedStudent: true, personal: true,
    description: 'الاسم الأول، المستوى والشعبة، حالة الحساب، والهاتف مقنَّعًا.',
    input: studentRef, output: z.object({ firstName: z.string(), level: z.string().nullable(), stream: z.string().nullable(), accountStatus: z.enum(['ACTIVE', 'BLOCKED', 'PENDING_OTP']), phone: maskedPhone.nullable() }) }),
  t({ name: 'get_student_subscription', category: 'student', access: 'read', callers: ALL, needsVerifiedStudent: true, personal: true,
    description: 'حالة الاشتراك وتاريخا البداية والنهاية من المصدر الحي.', input: studentRef, output: subscription }),
  t({ name: 'get_student_courses', category: 'student', access: 'read', callers: ALL, needsVerifiedStudent: true, personal: true,
    description: 'الدورات المفعّلة وحالة تفعيل كل دورة.', input: studentRef, output: z.object({ courses: z.array(course.extend({ activated: z.boolean() })) }) }),
  t({ name: 'get_student_progress', category: 'student', access: 'read', callers: ALL, needsVerifiedStudent: true, personal: true,
    description: 'نسبة التقدم لكل دورة وآخر نشاط.', input: studentRef, output: z.object({ courses: z.array(course), lastActivityAt: iso.nullable() }) }),
  t({ name: 'get_completed_lessons', category: 'student', access: 'read', callers: ALL, needsVerifiedStudent: true, personal: true,
    description: 'الدروس المكتملة (عناوين فقط، بلا روابط فيديو).', input: studentRef, output: z.object({ lessons: z.array(lesson) }) }),
  t({ name: 'get_remaining_lessons', category: 'student', access: 'read', callers: ALL, needsVerifiedStudent: true, personal: true,
    description: 'الدروس المتبقية بالترتيب المقترح.', input: studentRef, output: z.object({ lessons: z.array(lesson) }) }),
  t({ name: 'get_student_exam_results', category: 'student', access: 'read', callers: ALL, needsVerifiedStudent: true, personal: true,
    description: 'نتائج الاختبارات والمحاور الأضعف. لا تُرسل أبدًا في تعليق عام.', input: studentRef,
    output: z.object({ results: z.array(z.object({ title: z.string(), score: z.number(), outOf: z.number(), at: iso })), weakTopics: z.array(z.string()) }) }),
  t({ name: 'generate_revision_plan', category: 'student', access: 'read', callers: ALL, needsVerifiedStudent: true, personal: true,
    description: 'برنامج مراجعة يومي/أسبوعي من الدروس المتبقية والمحاور الأضعف، بمنهجية الدكتور حيقون.', input: z.object({ horizon: z.enum(['day', 'week']), minutesPerDay: z.number().int().min(15).max(300).default(60) }).strict(),
    output: z.object({ items: z.array(z.object({ day: z.string(), lessonId: z.string().uuid().nullable(), task: z.string(), minutes: z.number().int() })) }) }),

  // ── الدورات والمبيعات (عامة، أسعار حية) ──
  t({ name: 'list_available_courses', category: 'sales', access: 'read', callers: ALL, needsVerifiedStudent: false, personal: false,
    description: 'الدورات المنشورة حاليًا (حسب الشعبة إن ذُكرت).', input: z.object({ stream: z.string().max(40).optional() }).strict(), output: z.object({ courses: z.array(z.object({ slug: z.string(), title: z.string(), streams: z.array(z.string()) })) }) }),
  t({ name: 'get_course_details', category: 'sales', access: 'read', callers: ALL, needsVerifiedStudent: false, personal: false,
    description: 'وصف الدورة ومحتواها العام (بلا محتوى مدفوع).', input: z.object({ slug: z.string().max(120) }).strict(), output: z.object({ slug: z.string(), title: z.string(), summary: z.string(), offers: z.array(price) }) }),
  t({ name: 'get_course_price', category: 'sales', access: 'read', callers: ALL, needsVerifiedStudent: false, personal: false,
    description: 'السعر من الكتالوج الحي فقط. الروبوت لا يذكر سعرًا من ذاكرته.', input: z.object({ slug: z.string().max(120) }).strict(), output: z.object({ offers: z.array(price) }) }),
  t({ name: 'get_course_requirements', category: 'sales', access: 'read', callers: ALL, needsVerifiedStudent: false, personal: false,
    description: 'الشعب المسموحة، الجهاز المتوافق، اختبار التوافق قبل الدفع.', input: z.object({ slug: z.string().max(120) }).strict(), output: z.object({ streams: z.array(z.string()), deviceCheckRequired: z.boolean(), notes: z.array(z.string()) }) }),
  t({ name: 'recommend_course', category: 'sales', access: 'read', callers: ALL, needsVerifiedStudent: false, personal: false,
    description: 'يقترح دورة حسب المستوى والشعبة المصرّح بهما.', input: z.object({ level: z.string().max(40), stream: z.string().max(40) }).strict(), output: z.object({ slug: z.string().nullable(), reason: z.string() }) }),
  t({ name: 'generate_checkout_link', category: 'sales', access: 'read', callers: ALL, needsVerifiedStudent: false, personal: false,
    description: 'رابط الطلب الرسمي على madrasadz.com (مع رابط المسوّق إن وُجد). لا يغيّر السعر.', input: z.object({ slug: z.string().max(120), offerId: z.string().max(80) }).strict(), output: z.object({ url: z.string().url() }) }),
  t({ name: 'get_current_offers', category: 'sales', access: 'read', callers: ALL, needsVerifiedStudent: false, personal: false,
    description: 'العروض المعتمدة حاليًا من لوحة الإعدادات التجارية.', input: z.object({}).strict(), output: z.object({ offers: z.array(price.extend({ validUntil: iso.nullable() })) }) }),

  // ── الطلبات والتوصيل ──
  t({ name: 'get_student_orders', category: 'orders', access: 'read', callers: ALL, needsVerifiedStudent: true, personal: true,
    description: 'طلبات التلميذ المتحقَّق منه فقط.', input: studentRef, output: z.object({ orders: z.array(order) }) }),
  t({ name: 'get_order_status', category: 'orders', access: 'read', callers: ALL, needsVerifiedStudent: true, personal: true,
    description: 'حالة طلب يملكه التلميذ المتحقَّق منه (يرفض الخادم طلب غيره).', input: z.object({ orderRef: z.string().max(40) }).strict(), output: order }),
  t({ name: 'get_payment_status', category: 'orders', access: 'read', callers: ALL, needsVerifiedStudent: true, personal: true,
    description: 'حالة الدفع فقط (بلا أي معطيات بطاقة).', input: z.object({ orderRef: z.string().max(40) }).strict(), output: z.object({ paymentStatus: order.shape.paymentStatus }) }),
  t({ name: 'track_shipment', category: 'orders', access: 'read', callers: ALL, needsVerifiedStudent: true, personal: true,
    description: 'آخر أحداث التوصيل (48HR / Ecotrack).', input: z.object({ orderRef: z.string().max(40) }).strict(), output: z.object({ events: z.array(z.object({ status: z.string(), at: iso })) }) }),
  t({ name: 'get_delivery_status', category: 'orders', access: 'read', callers: ALL, needsVerifiedStudent: true, personal: true,
    description: 'ملخّص التوصيل: في الطريق / في المكتب / سُلّم / مُرتجع.', input: z.object({ orderRef: z.string().max(40) }).strict(), output: z.object({ deliveryStatus: z.string().nullable() }) }),

  // ── الدعم التقني ──
  t({ name: 'check_account_status', category: 'support', access: 'read', callers: ALL, needsVerifiedStudent: true, personal: true,
    description: 'محظور؟ OTP مؤكَّد؟ جلسات نشطة كم؟', input: studentRef, output: z.object({ blocked: z.boolean(), phoneVerified: z.boolean(), activeSessions: z.number().int() }) }),
  t({ name: 'check_subscription_access', category: 'support', access: 'read', callers: ALL, needsVerifiedStudent: true, personal: true,
    description: 'هل يحق له فتح دورة معيّنة الآن؟ ولماذا لا؟', input: z.object({ courseSlug: z.string().max(120) }).strict(), output: z.object({ allowed: z.boolean(), reason: z.string() }) }),
  t({ name: 'check_video_access', category: 'support', access: 'read', callers: ALL, needsVerifiedStudent: true, personal: true,
    description: 'نتيجة آخر اختبار توافق للجهاز وحالة قيد الجهاز الواحد. لا يعطي رابط فيديو ولا يغيّر DRM.', input: studentRef, output: z.object({ lastCompatResult: z.enum(['PASS', 'FAIL', 'NONE']), device: z.string().nullable(), singleDeviceLock: z.boolean() }) }),
  t({ name: 'diagnose_login_issue', category: 'support', access: 'read', callers: ALL, needsVerifiedStudent: false, personal: false,
    description: 'شجرة تشخيص الدخول/OTP (عامة، من قاعدة المعرفة).', input: z.object({ symptom: z.enum(['NO_OTP', 'WRONG_PASSWORD', 'BLOCKED', 'PHONE_TAKEN', 'OTHER']) }).strict(), output: z.object({ steps: z.array(z.string()), escalate: z.boolean() }) }),
  t({ name: 'diagnose_video_issue', category: 'support', access: 'read', callers: ALL, needsVerifiedStudent: false, personal: false,
    description: 'شجرة تشخيص الفيديو (Bunny/DRM/المتصفح/الجهاز).', input: z.object({ platform: z.enum(['android', 'ios', 'web']), symptom: z.enum(['BLACK_SCREEN', 'NOT_LOADING', 'ONE_DEVICE', 'GEO_BLOCK', 'OTHER']) }).strict(), output: z.object({ steps: z.array(z.string()), escalate: z.boolean() }) }),
  t({ name: 'create_support_ticket', category: 'support', access: 'safe_write', callers: ALL, needsVerifiedStudent: true, personal: true,
    description: 'يفتح تذكرة في نظام تذاكر المنصة مع خطوات التشخيص وملخّص المحادثة.', input: z.object({ kind: z.enum(['LOGIN', 'OTP', 'COURSE_MISSING', 'ACTIVATION', 'PAYMENT', 'VIDEO', 'ANDROID', 'IOS', 'BROWSER', 'OTHER']), priority: z.enum(['LOW', 'NORMAL', 'HIGH']), device: z.string().max(80).optional(), description: z.string().min(5).max(2000), diagnosticSteps: z.array(z.string().max(200)).max(20), conversationSummary: z.string().max(2000) }).strict(), output: z.object({ ticketId: z.string().uuid() }) }),
  t({ name: 'get_support_ticket_status', category: 'support', access: 'read', callers: ALL, needsVerifiedStudent: true, personal: true,
    description: 'تذاكر التلميذ السابقة وحالتها.', input: studentRef, output: z.object({ tickets: z.array(ticket) }) }),
  t({ name: 'escalate_to_human', category: 'support', access: 'safe_write', callers: ALL, needsVerifiedStudent: false, personal: false,
    description: 'يحوّل المحادثة لموظف ويوقف الرد الآلي فيها.', input: z.object({ reason: z.string().min(3).max(300) }).strict(), output: ok }),
  t({ name: 'request_admin_approval', category: 'support', access: 'approval_only', callers: ALL, needsVerifiedStudent: false, personal: false,
    description: 'العملية الحساسة الوحيدة المتاحة: طلب موافقة إدارية. لا ينفّذ شيئًا.', input: z.object({ action: z.enum(SENSITIVE_ACTIONS), reason: z.string().min(5).max(500), details: z.record(z.string().max(200)).default({}) }).strict(), output: z.object({ approvalId: z.string().uuid(), status: z.literal('PENDING') }) }),

  // ── التواصل (موظفون) ──
  t({ name: 'list_pending_messages', category: 'social', access: 'read', callers: STAFF, needsVerifiedStudent: false, personal: true,
    description: 'المحادثات التي تنتظر ردًّا أو تدخلًا.', input: z.object({ channel: z.enum(['facebook', 'instagram', 'platform']).optional(), limit: z.number().int().min(1).max(100).default(30) }).strict(), output: z.object({ conversations: z.array(z.object({ id: z.string().uuid(), channel: z.string(), lastText: z.string(), waitingSince: iso, needsHuman: z.boolean() })) }) }),
  t({ name: 'get_conversation_history', category: 'social', access: 'read', callers: STAFF, needsVerifiedStudent: false, personal: true,
    description: 'رسائل محادثة واحدة.', input: z.object({ conversationId: z.string().uuid(), limit: z.number().int().min(1).max(200).default(50) }).strict(), output: z.object({ messages: z.array(z.object({ from: z.enum(['user', 'bot', 'staff']), text: z.string(), at: iso })) }) }),
  t({ name: 'get_review_batch', category: 'social', access: 'read', callers: STAFF, needsVerifiedStudent: false, personal: true,
    description: 'دفعة واحدة لإشراف Claude: كل المحادثات المنتظرة مع آخر رسائلها ومعطيات التلميذ المتحقَّق منه (مقنّعة) — نداء واحد بدل ثلاثة لكل محادثة.',
    input: z.object({ limit: z.number().int().min(1).max(60).default(40), historyPerConversation: z.number().int().min(1).max(10).default(4) }).strict(),
    output: z.object({ rule: z.string().optional(), conversations: z.array(z.object({ id: z.string().uuid(), channel: z.string(), waitingSince: iso, verified: z.boolean(), studentSummary: z.string().nullable(), messages: z.array(z.object({ from: z.enum(['user', 'bot', 'staff']), text: z.string() })), knowledge: z.array(z.object({ slug: z.string(), topic: z.string(), title: z.string(), kind: z.enum(['answer', 'rule']), answer: z.string(), notes: z.string().nullable().optional() })).optional(), localDraft: z.object({ text: z.string(), by: z.string().nullable(), note: z.string() }).optional() })) }) }),
  t({ name: 'get_knowledge_base', category: 'social', access: 'read', callers: STAFF, needsVerifiedStudent: false, personal: false,
    description: 'قاعدة المعرفة المعتمدة من المالك: المصدر الوحيد لأجوبة Claude على التلاميذ. بلا مدخلات = كل المداخل المعتمدة بالموضوع؛ query = أقرب المداخل لنص التلميذ؛ topic = موضوع واحد. kind=answer جواب يُرسل للتلميذ بلغته دون إضافة معلومة، kind=rule قاعدة لك لا تُرسل. ما ليس هنا يُحوَّل للمدير (escalate=true).',
    input: z.object({ query: z.string().max(1000).optional(), topic: z.string().max(80).optional(), limit: z.number().int().min(1).max(100).default(100) }).strict(),
    output: z.object({ rule: z.string(), topics: z.array(z.string()), entries: z.array(z.object({ slug: z.string(), topic: z.string(), title: z.string(), kind: z.enum(['answer', 'rule']), answer: z.string(), notes: z.string().nullable().optional() }).extend({ questions: z.array(z.string()), score: z.number().optional() })) }) }),
  t({ name: 'update_knowledge_base', category: 'admin', access: 'safe_write', callers: ADMIN, needsVerifiedStudent: false, personal: false,
    description: 'إضافة أو تحديث مداخل قاعدة المعرفة المعتمدة (بالمعرّف slug)، أو أرشفة مدخل. للمالك: أضف فقط أجوبة اعتمدها المالك بنفسه. الجواب بلا أسعار (الأسعار من أدوات الأسعار) وبلا روابط.',
    input: z.object({ entries: z.array(z.object({ slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,60}$/), topic: z.string().min(1).max(80), title: z.string().min(1).max(300), kind: z.enum(['answer', 'rule']).default('answer'), questions: z.array(z.string().max(300)).max(60).default([]), answer: z.string().min(1).max(2000), notes: z.string().max(2000).optional() }).strict()).max(100).default([]), archive: z.array(z.string()).max(100).default([]) }).strict(),
    output: z.object({ created: z.number().int(), updated: z.number().int(), archived: z.number().int() }) }),
  t({ name: 'send_replies_batch', category: 'social', access: 'safe_write', callers: STAFF, needsVerifiedStudent: false, personal: false,
    description: 'إرسال عدة ردود يدوية دفعة واحدة (كل رد يمر بالتنقية). text بلا escalate = رد يُرسل للزبون كما هو، فاكتبه للزبون مباشرة. escalate=true = تحويل للمدير: text عندها ملاحظة داخلية للمدير وحده تظهر في التطبيق ولا تُرسل للزبون أبدًا، والزبون يتلقى سطرًا محايدًا ثابتًا من الخادم. أي نص يشبه ملاحظة داخلية (بضمير الغائب عن الزبون، أو يذكر الأدوات/المدير/التحويل) لا يُرسل ويُعامل كتحويل.',
    input: z.object({ replies: z.array(z.object({ conversationId: z.string().uuid(), text: z.string().min(1).max(2000).optional(), escalate: z.boolean().default(false) }).strict()).min(1).max(60) }).strict(),
    output: z.object({ sent: z.number().int(), escalated: z.number().int(), failed: z.array(z.string()) }) }),
  t({ name: 'send_social_reply', category: 'social', access: 'safe_write', callers: STAFF, needsVerifiedStudent: false, personal: false,
    description: 'ردّ يدوي (يوقف الرد الآلي في المحادثة تلقائيًا).', input: z.object({ conversationId: z.string().uuid(), text: z.string().min(1).max(2000) }).strict(), output: z.object({ messageId: z.string() }) }),
  t({ name: 'reply_to_comment', category: 'social', access: 'safe_write', callers: STAFF, needsVerifiedStudent: false, personal: false,
    description: 'رد عام على تعليق — يُرفض إن حوى معطيات شخصية.', input: z.object({ commentId: z.string().max(80), text: z.string().min(1).max(500) }).strict(), output: z.object({ replyId: z.string() }) }),
  t({ name: 'list_pending_comments', category: 'social', access: 'read', callers: STAFF, needsVerifiedStudent: false, personal: false,
    description: 'التعليقات العامة الجديدة على منشورات فيسبوك وإنستغرام التي لم يُردّ عليها بعد، مع نص المنشور الذي كُتبت تحته. الرد عليها بـ reply_comments_batch في نداء واحد: كل تعليق إما ردّ قصير أو skip.',
    input: z.object({ channel: z.enum(['facebook', 'instagram']).optional(), limit: z.number().int().min(1).max(60).default(40), sinceHours: z.number().int().min(1).max(168).default(48) }).strict(),
    output: z.object({ rule: z.string(), pending: z.number().int(), comments: z.array(z.object({ commentId: z.string(), channel: z.enum(['facebook', 'instagram']), account: z.string().nullable(), postId: z.string().nullable(), postText: z.string().nullable(), isReply: z.boolean(), underOurReply: z.boolean(), from: z.string().nullable(), text: z.string(), at: iso })) }) }),
  t({ name: 'reply_comments_batch', category: 'social', access: 'safe_write', callers: STAFF, needsVerifiedStudent: false, personal: false,
    description: 'معالجة عدة تعليقات عامة دفعة واحدة. text = ردّ علني قصير يُنشر تحت التعليق كما هو (يُرفض إن حوى معطيات شخصية أو رابطًا أو بدا ملاحظة داخلية). skip=true = لا ردّ على هذا التعليق (سبام، إساءة، تعليق لا يحتاج ردًّا) مع reason اختياري. التعليق المعالَج لا يعود في list_pending_comments.',
    input: z.object({ replies: z.array(z.object({ commentId: z.string().min(1).max(80), text: z.string().min(1).max(500).optional(), skip: z.boolean().default(false), reason: z.string().max(200).optional() }).strict()).min(1).max(60) }).strict(),
    output: z.object({ queued: z.number().int(), skipped: z.number().int(), failed: z.array(z.object({ commentId: z.string(), error: z.string() })) }) }),
  t({ name: 'assign_conversation', category: 'social', access: 'safe_write', callers: STAFF, needsVerifiedStudent: false, personal: false,
    description: 'إسناد محادثة لموظف.', input: z.object({ conversationId: z.string().uuid(), staffId: z.string().uuid() }).strict(), output: ok }),
  t({ name: 'pause_auto_reply', category: 'social', access: 'safe_write', callers: STAFF, needsVerifiedStudent: false, personal: false,
    description: 'إيقاف الرد الآلي في محادثة أو كليًّا (scope=all للمدير).', input: z.object({ conversationId: z.string().uuid().optional(), scope: z.enum(['conversation', 'all']).default('conversation') }).strict(), output: ok }),
  t({ name: 'resume_auto_reply', category: 'social', access: 'safe_write', callers: STAFF, needsVerifiedStudent: false, personal: false,
    description: 'استئناف الرد الآلي.', input: z.object({ conversationId: z.string().uuid().optional(), scope: z.enum(['conversation', 'all']).default('conversation') }).strict(), output: ok }),

  // ── الإدارة ──
  ...(['get_daily_report', 'get_weekly_report'] as const).map((name) =>
    t({ name, category: 'admin', access: 'read', callers: ADMIN, needsVerifiedStudent: false, personal: false,
      description: name === 'get_daily_report' ? 'تقرير اليوم (بتوقيت الجزائر).' : 'تقرير الأسبوع.', input: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).strict(),
      output: z.object({ conversations: z.number().int(), autoResolvedPct: z.number(), topQuestions: z.array(z.string()), techIssues: z.array(z.string()), topCourses: z.array(z.string()), stuck: z.number().int(), aiCostUsd: z.number(), kbSuggestions: z.array(z.string()) }) })),
  t({ name: 'get_common_questions', category: 'admin', access: 'read', callers: STAFF, needsVerifiedStudent: false, personal: false, description: 'الأسئلة الأكثر تكرارًا.', input: z.object({ days: z.number().int().min(1).max(90).default(7) }).strict(), output: z.object({ items: z.array(z.object({ question: z.string(), count: z.number().int() })) }) }),
  t({ name: 'get_unresolved_issues', category: 'admin', access: 'read', callers: STAFF, needsVerifiedStudent: false, personal: true, description: 'المحادثات والتذاكر العالقة.', input: z.object({}).strict(), output: z.object({ items: z.array(z.object({ id: z.string().uuid(), kind: z.string(), since: iso })) }) }),
  t({ name: 'get_sales_statistics', category: 'admin', access: 'read', callers: ADMIN, needsVerifiedStudent: false, personal: false, description: 'العملاء المحتملون والطلبات المنسوبة للمحادثات (حين يمكن قياسها بثقة).', input: z.object({ days: z.number().int().min(1).max(90).default(7) }).strict(), output: z.object({ leads: z.number().int(), attributedOrders: z.number().int(), attributionNote: z.string() }) }),
  t({ name: 'get_agent_performance', category: 'admin', access: 'read', callers: ADMIN, needsVerifiedStudent: false, personal: false, description: 'متوسط زمن الرد، نسبة الحل، التكلفة لكل طبقة.', input: z.object({ days: z.number().int().min(1).max(90).default(7) }).strict(), output: z.object({ avgFirstReplySec: z.number(), resolvedPct: z.number(), costByTier: z.record(z.number()) }) }),
  t({ name: 'get_pending_approvals', category: 'admin', access: 'read', callers: ADMIN, needsVerifiedStudent: false, personal: true, description: 'طلبات الموافقة المعلّقة.', input: z.object({}).strict(), output: z.object({ approvals: z.array(z.object({ id: z.string().uuid(), action: z.enum(SENSITIVE_ACTIONS), reason: z.string(), createdAt: iso })) }) })
] as const satisfies readonly ToolDef[]

export type ToolName = (typeof TOOLS)[number]['name']

const BY_NAME = new Map<string, ToolDef>(TOOLS.map((d) => [d.name, d as ToolDef]))
export function getTool(name: string): ToolDef | undefined {
  return BY_NAME.get(name)
}
