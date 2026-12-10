-- مفضلة التلميذ: قلب على الدرس أو الملف (قرار المالك 10 ديسمبر 2026)
CREATE TABLE IF NOT EXISTS "lesson_favorites" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "content_id" uuid NOT NULL REFERENCES "content"("id") ON DELETE CASCADE,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lesson_favorites_user_content_uq" UNIQUE ("user_id", "content_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lesson_favorites_user_idx" ON "lesson_favorites" ("user_id", "created_at");
