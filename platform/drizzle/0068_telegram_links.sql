-- ربط حساب المنصة ببوت تليغرام: رموز الزر لمرة واحدة + الروابط (15 ديسمبر 2026)
CREATE TABLE IF NOT EXISTS "telegram_link_codes" (
  "code_hash" text PRIMARY KEY NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "expires_at" timestamp with time zone NOT NULL,
  "used_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "telegram_link_codes_user_idx" ON "telegram_link_codes" ("user_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "telegram_links" (
  "user_id" uuid PRIMARY KEY NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "tg_user_id" text NOT NULL UNIQUE,
  "chat_id" text NOT NULL,
  "method" text NOT NULL,
  "linked_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "telegram_links_method_check" CHECK ("method" IN ('button', 'phone'))
);
