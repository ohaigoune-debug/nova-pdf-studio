-- مكان الملف في صفحة الدورة كما يختاره الأستاذ عند الرفع (الحصص المسجلة، الملفات، الفروض، الاختبارات)
ALTER TABLE "content" ADD COLUMN IF NOT EXISTS "course_section" text;
--> statement-breakpoint
ALTER TABLE "content" DROP CONSTRAINT IF EXISTS "content_course_section_check";
--> statement-breakpoint
ALTER TABLE "content" ADD CONSTRAINT "content_course_section_check" CHECK ("course_section" IS NULL OR "course_section" IN ('lessons', 'files', 'homework', 'tests'));
