ALTER TABLE "lesson_comments" DROP COLUMN IF EXISTS "image_file_id";
DROP INDEX IF EXISTS "lesson_comments_created_idx";
ALTER TABLE "lesson_comments" DROP CONSTRAINT IF EXISTS "lesson_comments_reply_author_check";
ALTER TABLE "lesson_comments" DROP COLUMN IF EXISTS "replied_at";
ALTER TABLE "lesson_comments" DROP COLUMN IF EXISTS "reply_author";
