-- أنواع اشتراك الدورة: سنوي، الفصول الثلاثة، المراجعة النهائية، مراجعة اختبار معيّن (TERM القديم يبقى صالحًا)
ALTER TABLE "courses" DROP CONSTRAINT IF EXISTS "courses_plan_check";
--> statement-breakpoint
ALTER TABLE "courses" ADD CONSTRAINT "courses_plan_check" CHECK ("plan" IN ('ANNUAL', 'TERM', 'TERM1', 'TERM2', 'TERM3', 'FINAL_REVIEW', 'EXAM_REVIEW'));
