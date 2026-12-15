-- NOVA Teacher (الأستاذ الذكي): تمييز كاتب الرد تحت تعليق الحصة، وصورة مرفقة بالتعليق (15 ديسمبر 2026).
-- reply_author = TEACHER (ردّ بشري) أو NOVA_TEACHER (الأستاذ الذكي). الردود القديمة كلها بشرية.
ALTER TABLE "lesson_comments" ADD COLUMN IF NOT EXISTS "reply_author" text;
--> statement-breakpoint
ALTER TABLE "lesson_comments" ADD COLUMN IF NOT EXISTS "replied_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "lesson_comments" SET "reply_author" = 'TEACHER', "replied_at" = COALESCE("moderated_at", "created_at") WHERE "reply" IS NOT NULL AND "reply_author" IS NULL;
--> statement-breakpoint
ALTER TABLE "lesson_comments" DROP CONSTRAINT IF EXISTS "lesson_comments_reply_author_check";
--> statement-breakpoint
ALTER TABLE "lesson_comments" ADD CONSTRAINT "lesson_comments_reply_author_check" CHECK ("reply_author" IS NULL OR "reply_author" IN ('TEACHER', 'NOVA_TEACHER'));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lesson_comments_created_idx" ON "lesson_comments" ("created_at", "id");
--> statement-breakpoint
-- صورة يرفقها التلميذ بتعليقه (ورقة تمرين، صفحة كتاب…) — اختيارية، خاصة، تُعرض برابط موقّع قصير العمر
ALTER TABLE "lesson_comments" ADD COLUMN IF NOT EXISTS "image_file_id" uuid REFERENCES "files"("id") ON DELETE SET NULL;
