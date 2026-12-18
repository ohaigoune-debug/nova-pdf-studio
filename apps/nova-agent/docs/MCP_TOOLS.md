# NOVA AGENT — أدوات MCP

> مولَّد آليًّا من `src/policy/catalog.ts` (50 أداة). لا تعدّله يدويًا.

**العنوان:** `https://agent.madrasadz.com/mcp` — OAuth 2.0 (Authorization Code + PKCE، تسجيل عميل ديناميكي) كما في Nova Social.

**قواعد عامة (في الخادم):** كل نداء يمر بـ`authorize()` ثم يُتحقق من مدخلاته ومخرجاته بـzod، ويُسجَّل في `mcp_calls` (الأداة، المستدعي، المدة، النتيجة، المدخلات بعد التنقية). أدوات التلميذ لا تقبل `studentId` من الروبوت: التلميذ يؤخذ من منحة التحقق.

**غير موجودة عمدًا:** تفعيل/تمديد اشتراك، تغيير سعر، تخفيض، إلغاء طلب، استرجاع، حذف حساب، تعديل نتيجة/دفع/صلاحيات — بدلها `request_admin_approval`.

المستدعون: `agent_auto` = الرد الآلي في محادثة، `staff` = موظف دعم، `admin` = المدير.

## أدوات التلاميذ

| الأداة | الوصول | المستدعون | تحقق التلميذ | شخصية | المدخلات | المخرجات |
|---|---|---|---|---|---|---|
| `verify_student_identity`<br>ينشئ رابط تحقق آمنًا على madrasadz.com (تسجيل دخول + OTP داخل المنصة) ويربط نتيجته بهذه المحادثة. لا يُطلب الرمز في الدردشة أبدًا. | كتابة آمنة | agent_auto, staff, admin | — | — | `{}` | `{ verifyUrl: string, expiresAt: ISO-date }` |
| `get_student_profile`<br>الاسم الأول، المستوى والشعبة، حالة الحساب، والهاتف مقنَّعًا. | قراءة | agent_auto, staff, admin | نعم | نعم | `{}` | `{ firstName: string, level: string \| null, stream: string \| null, accountStatus: 'ACTIVE' \| 'BLOCKED' \| 'PENDING_OTP', phone: string \| null }` |
| `get_student_subscription`<br>حالة الاشتراك وتاريخا البداية والنهاية من المصدر الحي. | قراءة | agent_auto, staff, admin | نعم | نعم | `{}` | `{ status: 'ACTIVE' \| 'EXPIRED' \| 'PENDING_ACTIVATION' \| 'NONE', plan: string \| null, startsAt: ISO-date \| null, endsAt: ISO-date \| null }` |
| `get_student_courses`<br>الدورات المفعّلة وحالة تفعيل كل دورة. | قراءة | agent_auto, staff, admin | نعم | نعم | `{}` | `{ courses: { id: uuid, title: string, progressPct: number \| null, activated: boolean }[] }` |
| `get_student_progress`<br>نسبة التقدم لكل دورة وآخر نشاط. | قراءة | agent_auto, staff, admin | نعم | نعم | `{}` | `{ courses: { id: uuid, title: string, progressPct: number \| null }[], lastActivityAt: ISO-date \| null }` |
| `get_completed_lessons`<br>الدروس المكتملة (عناوين فقط، بلا روابط فيديو). | قراءة | agent_auto, staff, admin | نعم | نعم | `{}` | `{ lessons: { id: uuid, title: string, courseId: uuid }[] }` |
| `get_remaining_lessons`<br>الدروس المتبقية بالترتيب المقترح. | قراءة | agent_auto, staff, admin | نعم | نعم | `{}` | `{ lessons: { id: uuid, title: string, courseId: uuid }[] }` |
| `get_student_exam_results`<br>نتائج الاختبارات والمحاور الأضعف. لا تُرسل أبدًا في تعليق عام. | قراءة | agent_auto, staff, admin | نعم | نعم | `{}` | `{ results: { title: string, score: number, outOf: number, at: ISO-date }[], weakTopics: string[] }` |
| `generate_revision_plan`<br>برنامج مراجعة يومي/أسبوعي من الدروس المتبقية والمحاور الأضعف، بمنهجية الدكتور حيقون. | قراءة | agent_auto, staff, admin | نعم | نعم | `{ horizon: 'day' \| 'week', minutesPerDay: int = 60 }` | `{ items: { day: string, lessonId: uuid \| null, task: string, minutes: int }[] }` |

## الدورات والمبيعات

| الأداة | الوصول | المستدعون | تحقق التلميذ | شخصية | المدخلات | المخرجات |
|---|---|---|---|---|---|---|
| `list_available_courses`<br>الدورات المنشورة حاليًا (حسب الشعبة إن ذُكرت). | قراءة | agent_auto, staff, admin | — | — | `{ stream: string? }` | `{ courses: { slug: string, title: string, streams: string[] }[] }` |
| `get_course_details`<br>وصف الدورة ومحتواها العام (بلا محتوى مدفوع). | قراءة | agent_auto, staff, admin | — | — | `{ slug: string }` | `{ slug: string, title: string, summary: string, offers: { productId: string, label: string, amountDzd: int, includesBook: boolean, source: "live" }[] }` |
| `get_course_price`<br>السعر من الكتالوج الحي فقط. الروبوت لا يذكر سعرًا من ذاكرته. | قراءة | agent_auto, staff, admin | — | — | `{ slug: string }` | `{ offers: { productId: string, label: string, amountDzd: int, includesBook: boolean, source: "live" }[] }` |
| `get_course_requirements`<br>الشعب المسموحة، الجهاز المتوافق، اختبار التوافق قبل الدفع. | قراءة | agent_auto, staff, admin | — | — | `{ slug: string }` | `{ streams: string[], deviceCheckRequired: boolean, notes: string[] }` |
| `recommend_course`<br>يقترح دورة حسب المستوى والشعبة المصرّح بهما. | قراءة | agent_auto, staff, admin | — | — | `{ level: string, stream: string }` | `{ slug: string \| null, reason: string }` |
| `generate_checkout_link`<br>رابط الطلب الرسمي على madrasadz.com (مع رابط المسوّق إن وُجد). لا يغيّر السعر. | قراءة | agent_auto, staff, admin | — | — | `{ slug: string, offerId: string }` | `{ url: string }` |
| `get_current_offers`<br>العروض المعتمدة حاليًا من لوحة الإعدادات التجارية. | قراءة | agent_auto, staff, admin | — | — | `{}` | `{ offers: { productId: string, label: string, amountDzd: int, includesBook: boolean, source: "live", validUntil: ISO-date \| null }[] }` |

## الطلبات والتوصيل

| الأداة | الوصول | المستدعون | تحقق التلميذ | شخصية | المدخلات | المخرجات |
|---|---|---|---|---|---|---|
| `get_student_orders`<br>طلبات التلميذ المتحقَّق منه فقط. | قراءة | agent_auto, staff, admin | نعم | نعم | `{}` | `{ orders: { id: uuid, ref: string, status: string, paymentStatus: 'PAID' \| 'COD_PENDING' \| 'COD_COLLECTED' \| 'FAILED' \| 'REFUNDED' \| 'UNKNOWN', deliveryStatus: string \| null, trackingRef: string \| null, createdAt: ISO-date }[] }` |
| `get_order_status`<br>حالة طلب يملكه التلميذ المتحقَّق منه (يرفض الخادم طلب غيره). | قراءة | agent_auto, staff, admin | نعم | نعم | `{ orderRef: string }` | `{ id: uuid, ref: string, status: string, paymentStatus: 'PAID' \| 'COD_PENDING' \| 'COD_COLLECTED' \| 'FAILED' \| 'REFUNDED' \| 'UNKNOWN', deliveryStatus: string \| null, trackingRef: string \| null, createdAt: ISO-date }` |
| `get_payment_status`<br>حالة الدفع فقط (بلا أي معطيات بطاقة). | قراءة | agent_auto, staff, admin | نعم | نعم | `{ orderRef: string }` | `{ paymentStatus: 'PAID' \| 'COD_PENDING' \| 'COD_COLLECTED' \| 'FAILED' \| 'REFUNDED' \| 'UNKNOWN' }` |
| `track_shipment`<br>آخر أحداث التوصيل (48HR / Ecotrack). | قراءة | agent_auto, staff, admin | نعم | نعم | `{ orderRef: string }` | `{ events: { status: string, at: ISO-date }[] }` |
| `get_delivery_status`<br>ملخّص التوصيل: في الطريق / في المكتب / سُلّم / مُرتجع. | قراءة | agent_auto, staff, admin | نعم | نعم | `{ orderRef: string }` | `{ deliveryStatus: string \| null }` |

## الدعم التقني

| الأداة | الوصول | المستدعون | تحقق التلميذ | شخصية | المدخلات | المخرجات |
|---|---|---|---|---|---|---|
| `check_account_status`<br>محظور؟ OTP مؤكَّد؟ جلسات نشطة كم؟ | قراءة | agent_auto, staff, admin | نعم | نعم | `{}` | `{ blocked: boolean, phoneVerified: boolean, activeSessions: int }` |
| `check_subscription_access`<br>هل يحق له فتح دورة معيّنة الآن؟ ولماذا لا؟ | قراءة | agent_auto, staff, admin | نعم | نعم | `{ courseSlug: string }` | `{ allowed: boolean, reason: string }` |
| `check_video_access`<br>نتيجة آخر اختبار توافق للجهاز وحالة قيد الجهاز الواحد. لا يعطي رابط فيديو ولا يغيّر DRM. | قراءة | agent_auto, staff, admin | نعم | نعم | `{}` | `{ lastCompatResult: 'PASS' \| 'FAIL' \| 'NONE', device: string \| null, singleDeviceLock: boolean }` |
| `diagnose_login_issue`<br>شجرة تشخيص الدخول/OTP (عامة، من قاعدة المعرفة). | قراءة | agent_auto, staff, admin | — | — | `{ symptom: 'NO_OTP' \| 'WRONG_PASSWORD' \| 'BLOCKED' \| 'PHONE_TAKEN' \| 'OTHER' }` | `{ steps: string[], escalate: boolean }` |
| `diagnose_video_issue`<br>شجرة تشخيص الفيديو (Bunny/DRM/المتصفح/الجهاز). | قراءة | agent_auto, staff, admin | — | — | `{ platform: 'android' \| 'ios' \| 'web', symptom: 'BLACK_SCREEN' \| 'NOT_LOADING' \| 'ONE_DEVICE' \| 'GEO_BLOCK' \| 'OTHER' }` | `{ steps: string[], escalate: boolean }` |
| `create_support_ticket`<br>يفتح تذكرة في نظام تذاكر المنصة مع خطوات التشخيص وملخّص المحادثة. | كتابة آمنة | agent_auto, staff, admin | نعم | نعم | `{ kind: 'LOGIN' \| 'OTP' \| 'COURSE_MISSING' \| 'ACTIVATION' \| 'PAYMENT' \| 'VIDEO' \| 'ANDROID' \| 'IOS' \| 'BROWSER' \| 'OTHER', priority: 'LOW' \| 'NORMAL' \| 'HIGH', device: string?, description: string, diagnosticSteps: string[], conversationSummary: string }` | `{ ticketId: uuid }` |
| `get_support_ticket_status`<br>تذاكر التلميذ السابقة وحالتها. | قراءة | agent_auto, staff, admin | نعم | نعم | `{}` | `{ tickets: { id: uuid, status: string, kind: string, subject: string, lastMessageAt: ISO-date }[] }` |
| `escalate_to_human`<br>يحوّل المحادثة لموظف ويوقف الرد الآلي فيها. | كتابة آمنة | agent_auto, staff, admin | — | — | `{ reason: string }` | `{ ok: true }` |
| `request_admin_approval`<br>العملية الحساسة الوحيدة المتاحة: طلب موافقة إدارية. لا ينفّذ شيئًا. | طلب موافقة فقط | agent_auto, staff, admin | — | — | `{ action: 'ACTIVATE_SUBSCRIPTION' \| 'EXTEND_SUBSCRIPTION' \| 'CHANGE_PRICE' \| 'GRANT_DISCOUNT' \| 'CANCEL_ORDER' \| 'REFUND' \| 'DELETE_ACCOUNT' \| 'EDIT_EXAM_RESULT' \| 'CHANGE_PAYMENT_DATA' \| 'CHANGE_USER_ROLE', reason: string, details: Record<string, string> = {} }` | `{ approvalId: uuid, status: "PENDING" }` |

## التواصل

| الأداة | الوصول | المستدعون | تحقق التلميذ | شخصية | المدخلات | المخرجات |
|---|---|---|---|---|---|---|
| `list_pending_messages`<br>المحادثات التي تنتظر ردًّا أو تدخلًا. | قراءة | staff, admin | — | نعم | `{ channel: 'facebook' \| 'instagram' \| 'platform'?, limit: int = 30 }` | `{ conversations: { id: uuid, channel: string, lastText: string, waitingSince: ISO-date, needsHuman: boolean }[] }` |
| `get_conversation_history`<br>رسائل محادثة واحدة. | قراءة | staff, admin | — | نعم | `{ conversationId: uuid, limit: int = 50 }` | `{ messages: { from: 'user' \| 'bot' \| 'staff', text: string, at: ISO-date }[] }` |
| `get_review_batch`<br>دفعة واحدة لإشراف Claude: كل المحادثات المنتظرة مع آخر رسائلها ومعطيات التلميذ المتحقَّق منه (مقنّعة) — نداء واحد بدل ثلاثة لكل محادثة. | قراءة | staff, admin | — | نعم | `{ limit: int = 40, historyPerConversation: int = 4 }` | `{ rule: string?, conversations: { id: uuid, channel: string, waitingSince: ISO-date, verified: boolean, studentSummary: string \| null, messages: { from: 'user' \| 'bot' \| 'staff', text: string }[], knowledge: { slug: string, topic: string, title: string, kind: 'answer' \| 'rule', answer: string, notes: string \| null? }[]?, localDraft: { text: string, by: string \| null, note: string }? }[] }` |
| `get_knowledge_base`<br>قاعدة المعرفة المعتمدة من المالك: المصدر الوحيد لأجوبة Claude على التلاميذ. بلا مدخلات = كل المداخل المعتمدة بالموضوع؛ query = أقرب المداخل لنص التلميذ؛ topic = موضوع واحد. kind=answer جواب يُرسل للتلميذ بلغته دون إضافة معلومة، kind=rule قاعدة لك لا تُرسل. ما ليس هنا يُحوَّل للمدير (escalate=true). | قراءة | staff, admin | — | — | `{ query: string?, topic: string?, limit: int = 100 }` | `{ rule: string, topics: string[], entries: { slug: string, topic: string, title: string, kind: 'answer' \| 'rule', answer: string, notes: string \| null?, questions: string[], score: number? }[] }` |
| `send_replies_batch`<br>إرسال عدة ردود يدوية دفعة واحدة (كل رد يمر بالتنقية). text بلا escalate = رد يُرسل للزبون كما هو، فاكتبه للزبون مباشرة. escalate=true = تحويل للمدير: text عندها ملاحظة داخلية للمدير وحده تظهر في التطبيق ولا تُرسل للزبون أبدًا، والزبون يتلقى سطرًا محايدًا ثابتًا من الخادم. أي نص يشبه ملاحظة داخلية (بضمير الغائب عن الزبون، أو يذكر الأدوات/المدير/التحويل) لا يُرسل ويُعامل كتحويل. | كتابة آمنة | staff, admin | — | — | `{ replies: { conversationId: uuid, text: string?, escalate: boolean = false }[] }` | `{ sent: int, escalated: int, failed: string[] }` |
| `send_social_reply`<br>ردّ يدوي (يوقف الرد الآلي في المحادثة تلقائيًا). | كتابة آمنة | staff, admin | — | — | `{ conversationId: uuid, text: string }` | `{ messageId: string }` |
| `reply_to_comment`<br>رد عام على تعليق — يُرفض إن حوى معطيات شخصية. | كتابة آمنة | staff, admin | — | — | `{ commentId: string, text: string }` | `{ replyId: string }` |
| `list_pending_comments`<br>التعليقات العامة الجديدة على منشورات فيسبوك وإنستغرام التي لم يُردّ عليها بعد، مع نص المنشور الذي كُتبت تحته. الرد عليها بـ reply_comments_batch في نداء واحد: كل تعليق إما ردّ قصير أو skip. | قراءة | staff, admin | — | — | `{ channel: 'facebook' \| 'instagram'?, limit: int = 40, sinceHours: int = 48 }` | `{ rule: string, pending: int, comments: { commentId: string, channel: 'facebook' \| 'instagram', account: string \| null, postId: string \| null, postText: string \| null, isReply: boolean, underOurReply: boolean, from: string \| null, text: string, at: ISO-date }[] }` |
| `reply_comments_batch`<br>معالجة عدة تعليقات عامة دفعة واحدة. text = ردّ علني قصير يُنشر تحت التعليق كما هو (يُرفض إن حوى معطيات شخصية أو رابطًا أو بدا ملاحظة داخلية). skip=true = لا ردّ على هذا التعليق (سبام، إساءة، تعليق لا يحتاج ردًّا) مع reason اختياري. التعليق المعالَج لا يعود في list_pending_comments. | كتابة آمنة | staff, admin | — | — | `{ replies: { commentId: string, text: string?, skip: boolean = false, reason: string? }[] }` | `{ queued: int, skipped: int, failed: { commentId: string, error: string }[] }` |
| `assign_conversation`<br>إسناد محادثة لموظف. | كتابة آمنة | staff, admin | — | — | `{ conversationId: uuid, staffId: uuid }` | `{ ok: true }` |
| `pause_auto_reply`<br>إيقاف الرد الآلي في محادثة أو كليًّا (scope=all للمدير). | كتابة آمنة | staff, admin | — | — | `{ conversationId: uuid?, scope: 'conversation' \| 'all' = "conversation" }` | `{ ok: true }` |
| `resume_auto_reply`<br>استئناف الرد الآلي. | كتابة آمنة | staff, admin | — | — | `{ conversationId: uuid?, scope: 'conversation' \| 'all' = "conversation" }` | `{ ok: true }` |

## الإدارة

| الأداة | الوصول | المستدعون | تحقق التلميذ | شخصية | المدخلات | المخرجات |
|---|---|---|---|---|---|---|
| `update_knowledge_base`<br>إضافة أو تحديث مداخل قاعدة المعرفة المعتمدة (بالمعرّف slug)، أو أرشفة مدخل. للمالك: أضف فقط أجوبة اعتمدها المالك بنفسه. الجواب بلا أسعار (الأسعار من أدوات الأسعار) وبلا روابط. | كتابة آمنة | admin | — | — | `{ entries: { slug: string, topic: string, title: string, kind: 'answer' \| 'rule' = "answer", questions: string[] = [], answer: string, notes: string? }[] = [], archive: string[] = [] }` | `{ created: int, updated: int, archived: int }` |
| `get_daily_report`<br>تقرير اليوم (بتوقيت الجزائر). | قراءة | admin | — | — | `{ date: string? }` | `{ conversations: int, autoResolvedPct: number, topQuestions: string[], techIssues: string[], topCourses: string[], stuck: int, aiCostUsd: number, kbSuggestions: string[] }` |
| `get_weekly_report`<br>تقرير الأسبوع. | قراءة | admin | — | — | `{ date: string? }` | `{ conversations: int, autoResolvedPct: number, topQuestions: string[], techIssues: string[], topCourses: string[], stuck: int, aiCostUsd: number, kbSuggestions: string[] }` |
| `get_common_questions`<br>الأسئلة الأكثر تكرارًا. | قراءة | staff, admin | — | — | `{ days: int = 7 }` | `{ items: { question: string, count: int }[] }` |
| `get_unresolved_issues`<br>المحادثات والتذاكر العالقة. | قراءة | staff, admin | — | نعم | `{}` | `{ items: { id: uuid, kind: string, since: ISO-date }[] }` |
| `get_sales_statistics`<br>العملاء المحتملون والطلبات المنسوبة للمحادثات (حين يمكن قياسها بثقة). | قراءة | admin | — | — | `{ days: int = 7 }` | `{ leads: int, attributedOrders: int, attributionNote: string }` |
| `get_agent_performance`<br>متوسط زمن الرد، نسبة الحل، التكلفة لكل طبقة. | قراءة | admin | — | — | `{ days: int = 7 }` | `{ avgFirstReplySec: number, resolvedPct: number, costByTier: Record<string, number> }` |
| `get_pending_approvals`<br>طلبات الموافقة المعلّقة. | قراءة | admin | — | نعم | `{}` | `{ approvals: { id: uuid, action: 'ACTIVATE_SUBSCRIPTION' \| 'EXTEND_SUBSCRIPTION' \| 'CHANGE_PRICE' \| 'GRANT_DISCOUNT' \| 'CANCEL_ORDER' \| 'REFUND' \| 'DELETE_ACCOUNT' \| 'EDIT_EXAM_RESULT' \| 'CHANGE_PAYMENT_DATA' \| 'CHANGE_USER_ROLE', reason: string, createdAt: ISO-date }[] }` |
