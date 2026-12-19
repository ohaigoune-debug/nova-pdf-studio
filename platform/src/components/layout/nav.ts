import type { AssistantScope, UserRole } from '@/server/db/schema/enums'
import { t } from '@/i18n'
import { STUDENT_HUBS, STUDENT_MENU_ORDER, hubPaths, type StudentHubKey } from '@/lib/student-hubs'

/** iconKey = اسم أيقونة lucide (PascalCase) يُحلّ في العميل */
export interface NavItem {
  href: string
  label: string
  iconKey: string
  exact?: boolean
  /** مسارات أخرى تُفعّل هذا المدخل (تبويبات المجمّع) */
  also?: string[]
  children?: NavItem[]
}

/** مدخل قائمة لمجمّع تلميذ: يفتح التبويب الأول ويبقى مفعّلاً في كل تبويباته */
function hubItem(key: StudentHubKey): NavItem {
  const h = STUDENT_HUBS[key]
  return { href: h.href, label: h.label, iconKey: h.iconKey, also: hubPaths(key) }
}

export interface NavSection {
  title?: string
  collapsible?: boolean
  items: NavItem[]
}

/**
 * أدوات الأستاذ التي خرجت من القائمة المبسّطة — تبقى في /teacher/tools وبمساراتها نفسها.
 * الحضور (الماسح، الحصص الحضورية، قوائم الحضور، أكواد الأفواج، المساعدون) مخفي بقرار المالك (2026-10-24).
 */
export const TEACHER_TOOLS: (NavItem & { group: string })[] = [
  { group: 'التقييم', href: '/teacher/quizzes', label: 'اختبارات QCM', iconKey: 'ListChecks' },
  { group: 'التقييم', href: '/teacher/assignments', label: t('nav.assignments'), iconKey: 'ClipboardList' },
  { group: 'التقييم', href: '/teacher/exams', label: 'الامتحانات', iconKey: 'FileText' },
  { group: 'التقييم', href: '/teacher/bank', label: 'بنك الأسئلة', iconKey: 'Library' },
  { group: 'التقييم', href: '/teacher/rubrics', label: t('rubrics.title'), iconKey: 'ClipboardCheck' },
  { group: 'المحتوى', href: '/teacher/files', label: t('nav.files'), iconKey: 'FolderOpen' },
  { group: 'المحتوى', href: '/teacher/library', label: 'مكتبتي', iconKey: 'BookMarked' },
  { group: 'المحتوى', href: '/teacher/drive', label: 'مكتبة Drive', iconKey: 'HardDrive' },
  { group: 'المحتوى', href: '/teacher/market', label: 'سوق الأساتذة', iconKey: 'Store' },
  { group: 'المحتوى', href: '/teacher/announcements', label: 'الإشعارات للتلاميذ', iconKey: 'Megaphone' },
  { group: 'المتابعة', href: '/teacher/groups', label: 'الأفواج', iconKey: 'UsersRound' },
  { group: 'المتابعة', href: '/teacher/reports', label: t('nav.reports'), iconKey: 'BarChart3' },
  { group: 'المتابعة', href: '/teacher/ai-insights', label: t('nav.aiInsights'), iconKey: 'Brain' }
]

/**
 * أدوات المشرف التي خرجت من القائمة الجانبية (قرار المالك 16 نوفمبر 2026: قائمة احترافية بخمسة أبواب فقط).
 * لا شيء حُذف: كل صفحة بمسارها نفسه، ومجموعة في «الإعدادات ← أدوات متقدمة» (/admin/tools).
 */
export const ADMIN_TOOLS: (NavItem & { group: string })[] = [
  { group: 'تطبيق الآيفون', href: '/admin/play', label: 'MADRASADZ PLAY', iconKey: 'Gamepad2' },
  { group: 'تطبيق الآيفون', href: '/admin/exam-engine', label: 'محرّك الامتحانات', iconKey: 'Cog' },
  { group: 'تطبيق الآيفون', href: '/admin/bac-bank', label: 'بنك البكالوريا', iconKey: 'Database' },
  { group: 'المحتوى العام', href: '/admin/publish', label: 'النشر في المكتبة العامة', iconKey: 'Upload' },
  { group: 'المحتوى العام', href: '/admin/curriculum', label: 'المنهاج والمكتبة', iconKey: 'Network' },
  { group: 'المحتوى العام', href: '/admin/content', label: t('nav.content'), iconKey: 'FileText' },
  { group: 'الحسابات', href: '/admin/users', label: t('nav.users'), iconKey: 'UserRound' },
  { group: 'الحسابات', href: '/admin/teachers', label: t('nav.teachers'), iconKey: 'GraduationCap' },
  { group: 'الحسابات', href: '/admin/groups', label: t('common.groups'), iconKey: 'UsersRound' },
  { group: 'المتابعة', href: '/admin/logs', label: t('nav.logs'), iconKey: 'ScrollText' },
  { group: 'المتابعة', href: '/admin/notifications', label: t('common.notifications'), iconKey: 'BellRing' },
  { group: 'غير مستعملة حاليًا', href: '/admin/educators', label: 'دليل الأساتذة', iconKey: 'PlayCircle' },
  { group: 'غير مستعملة حاليًا', href: '/admin/market', label: 'سوق الأساتذة', iconKey: 'Store' }
]

export function navFor(role: UserRole, opts: { assistantScope?: AssistantScope } = {}): NavSection[] {
  switch (role) {
    case 'STUDENT':
      // قرار المالك (21 نوفمبر 2026): ستة مداخل بلا عناوين فرعية — دوراتي، الكتب والدورات، تفعيل دورة، العب،
      // الشكاوى والدعم، حسابي. الرئيسية من الشعار وشريط الهاتف؛ الصفحات القديمة باقية بمساراتها.
      return [{ items: STUDENT_MENU_ORDER.map(hubItem) }]
    case 'TEACHER':
      // قرار المالك (2026-10-24): المسجّلون، المداخيل، نشر المحتوى، التفاعل — فقط. بقية الأدوات في /teacher/tools.
      return [
        {
          items: [
            { href: '/teacher', label: 'المسجّلون والمداخيل', iconKey: 'LayoutDashboard', exact: true },
            { href: '/teacher/students', label: 'المسجّلون', iconKey: 'Users' },
            // قرار المالك (24 نوفمبر 2026): نصيب الأستاذ من مبيعات دوراته
            { href: '/teacher/earnings', label: 'مستحقّاتي', iconKey: 'Wallet' }
          ]
        },
        {
          title: 'نشر المحتوى',
          items: [
            { href: '/teacher/publish', label: 'نشر درس / ملف / اختبار', iconKey: 'Upload' },
            { href: '/teacher/content', label: 'المحتوى والحصص السابقة', iconKey: 'BookOpen' }
          ]
        },
        {
          title: 'التفاعل',
          items: [
            { href: '/teacher/classroom', label: 'المنتدى', iconKey: 'MessagesSquare' },
            { href: '/teacher/comments', label: 'تعليقات الحصص', iconKey: 'MessageSquare' },
            // قرار المالك (24 نوفمبر 2026): الأستاذ المساعد يردّ ويراجع التعليقات — يُضاف من هنا
            { href: '/teacher/assistants', label: 'الأستاذ المساعد', iconKey: 'UserPlus' }
          ]
        },
        {
          title: 'الحساب',
          items: [
            { href: '/teacher/notifications', label: t('common.notifications'), iconKey: 'BellRing' },
            { href: '/teacher/settings', label: t('nav.settings'), iconKey: 'Settings' },
            { href: '/teacher/tools', label: 'أدوات أخرى', iconKey: 'Wrench', also: TEACHER_TOOLS.map((x) => x.href) }
          ]
        }
      ]
    case 'ASSISTANT':
      // «الأستاذ المساعد» (قرار المالك 13-14 نوفمبر 2026): القسم الافتراضي وحده، ثم حسابه
      if (opts.assistantScope === 'CLASSROOM')
        return [
          {
            items: [
              { href: '/assistant/classroom', label: 'المنتدى', iconKey: 'MessagesSquare' },
              { href: '/assistant/earnings', label: 'أرباحي', iconKey: 'Wallet' }
            ]
          },
          {
            title: 'الحساب',
            items: [
              { href: '/assistant/notifications', label: t('common.notifications'), iconKey: 'BellRing' },
              { href: '/assistant/settings', label: t('nav.settings'), iconKey: 'Settings' }
            ]
          }
        ]
      return [
        {
          items: [
            { href: '/assistant', label: t('nav.dashboard'), iconKey: 'LayoutDashboard', exact: true },
            { href: '/assistant/students', label: t('nav.students'), iconKey: 'Users' }
          ]
        },
        {
          title: 'الحساب',
          items: [
            { href: '/assistant/notifications', label: t('common.notifications'), iconKey: 'BellRing' },
            { href: '/assistant/settings', label: t('nav.settings'), iconKey: 'Settings' }
          ]
        }
      ]
    case 'CONTENT_UPLOADER':
      // رافع المحتوى: دوراته المسندة فقط (طلب المالك 1 نوفمبر 2026)
      return [{ items: [{ href: '/studio', label: 'دوراتي ودروسها', iconKey: 'GraduationCap' }] }]
    case 'MANAGER':
      // مدير العمليات: نقاط البيع، المسوّقون وطلبات الشراكة، والمال المستلَم والمدفوع (قرار المالك 2 نوفمبر 2026)
      return [{ items: [
        { href: '/admin/points-of-sale', label: 'نقاط البيع', iconKey: 'Store' },
        { href: '/admin/affiliates', label: 'المسوّقون وطلبات الشراكة', iconKey: 'Megaphone' },
        { href: '/admin/notifications', label: 'الإشعارات', iconKey: 'BellRing' }
      ] }]
    case 'CONFIRMER':
      return [{ items: [
        { href: '/admin/store/confirm', label: 'طابور التأكيد', iconKey: 'PhoneCall', exact: true },
        { href: '/admin/store', label: 'الطلبات', iconKey: 'ShoppingBag', exact: true },
        { href: '/admin/callcenter', label: 'مركز الاتصال', iconKey: 'PhoneCall', exact: true },
        { href: '/admin/scope-requests', label: 'طلبات تغيير الشعبة', iconKey: 'Shuffle' }
      ] }]
    case 'SUPER_ADMIN':
      return [
        {
          items: [
            // ستّة أبواب (تبسيط 1 نوفمبر، ثم إلغاء «المزيد» 16 نوفمبر، ثم «مداخيل المنصة» 24 نوفمبر 2026):
            // ما يخصّ الدورة داخل الدورات، وما يخصّ التلميذ داخل التلاميذ، والبقية في الإعدادات ← أدوات متقدمة.
            { href: '/admin', label: 'الرئيسية', iconKey: 'LayoutDashboard', exact: true },
            // قرار المالك (24 نوفمبر 2026): تبويب «مداخيل المنصة»
            { href: '/admin/revenue', label: 'مداخيل المنصة', iconKey: 'Wallet' },
            {
              href: '/admin/courses', label: 'الدورات والدروس', iconKey: 'GraduationCap',
              children: [
                { href: '/admin/courses', label: 'الدورات والدروس', iconKey: 'GraduationCap' },
                { href: '/admin/live', label: 'الحصص المباشرة', iconKey: 'Radio' },
                // صفحات عامة لجلب التلاميذ من الترويج (17 نوفمبر 2026)
                { href: '/admin/landing', label: 'صفحات الهبوط', iconKey: 'Megaphone' }
              ]
            },
            {
              href: '/admin/students', label: 'التلاميذ', iconKey: 'Users',
              children: [
                { href: '/admin/students', label: 'قائمة التلاميذ', iconKey: 'Users' },
                { href: '/admin/support', label: 'الشكاوى', iconKey: 'LifeBuoy' },
                { href: '/admin/security/leaks', label: 'كشف التسريب', iconKey: 'ScanSearch' },
                { href: '/admin/security/watch-risk', label: 'نشاط مشبوه', iconKey: 'Flame' }
              ]
            },
            {
              href: '/admin/store', label: 'الطلبات', iconKey: 'ShoppingBag',
              children: [
                { href: '/admin/store', label: 'طلبات الدورات', iconKey: 'ShoppingBag', exact: true },
                { href: '/admin/store/confirm', label: 'طابور التأكيد', iconKey: 'PhoneCall' },
                { href: '/admin/delivery', label: 'التوصيل', iconKey: 'Truck' },
                // مركز الاتصال الذكي: رسائل ومكالمات آلية من حالات 48HR (27 نوفمبر 2026)
                { href: '/admin/callcenter', label: 'مركز الاتصال', iconKey: 'PhoneCall' },
                { href: '/admin/points-of-sale', label: 'نقاط البيع', iconKey: 'Store' },
                { href: '/admin/affiliates', label: 'المسوّقون', iconKey: 'Megaphone' },
                { href: '/admin/scope-requests', label: 'طلبات تغيير الشعبة', iconKey: 'Shuffle' },
                { href: '/admin/invoices', label: 'الفواتير', iconKey: 'Receipt' },
                // من أرجع طلبًا بلا سبب: البطاقة فقط (17 نوفمبر 2026)
                { href: '/admin/store/cod-blocks', label: 'ممنوعون من الدفع عند الاستلام', iconKey: 'CreditCard' }
              ]
            },
            {
              href: '/admin/settings', label: 'الإعدادات', iconKey: 'Settings',
              children: [
                { href: '/admin/settings', label: 'الإعدادات العامة', iconKey: 'Settings', exact: true },
                { href: '/admin/employees', label: 'الموظفون ورافعو المحتوى', iconKey: 'UsersRound' },
                { href: '/admin/settings/video', label: 'الفيديو (Bunny)', iconKey: 'Video' },
                { href: '/admin/settings/payment', label: 'الدفع الإلكتروني', iconKey: 'CreditCard' },
                { href: '/admin/settings/support-ai', label: 'مساعد الدعم الذكي', iconKey: 'Bot' },
                { href: '/admin/settings/student-menu', label: 'أقسام حساب التلميذ', iconKey: 'EyeOff' },
                { href: '/admin/assistants-pay', label: 'أجور الأستاذ المساعد', iconKey: 'Wallet' },
                { href: '/admin/settings/apps', label: 'تطبيق الآيفون', iconKey: 'Smartphone' },
                // كشف التسريب صار تحت «التلاميذ»؛ exact حتى لا يُضاء «الأمان» معه
                { href: '/admin/security', label: t('nav.security'), iconKey: 'Shield', exact: true },
                { href: '/admin/storage', label: t('nav.storage'), iconKey: 'HardDrive' },
                { href: '/admin/ai', label: t('nav.ai'), iconKey: 'Cpu' },
                { href: '/admin/tools', label: 'أدوات متقدمة', iconKey: 'Wrench', also: ADMIN_TOOLS.map((x) => x.href) }
              ]
            }
          ]
        }
      ]
    default:
      return []
  }
}
