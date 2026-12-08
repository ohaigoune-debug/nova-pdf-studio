/** أنواع اشتراك الدورة (قرار المالك 8 ديسمبر 2026). TERM قديم: يبقى صالحًا للدورات الموجودة فقط */
export const COURSE_PLANS = ['ANNUAL', 'TERM1', 'TERM2', 'TERM3', 'FINAL_REVIEW', 'EXAM_REVIEW'] as const
export type CoursePlan = (typeof COURSE_PLANS)[number]
export type StoredCoursePlan = CoursePlan | 'TERM'

export const COURSE_PLAN_LABEL_AR: Record<StoredCoursePlan, string> = {
  ANNUAL: 'اشتراك سنوي',
  TERM1: 'اشتراك الفصل الأول',
  TERM2: 'اشتراك الفصل الثاني',
  TERM3: 'اشتراك الفصل الثالث',
  FINAL_REVIEW: 'اشتراك المراجعة النهائية',
  EXAM_REVIEW: 'مراجعة لاختبار معيّن',
  TERM: 'اشتراك فصلي (قديم)',
}

export function isCoursePlan(v: unknown): v is CoursePlan {
  return typeof v === 'string' && (COURSE_PLANS as readonly string[]).includes(v)
}
