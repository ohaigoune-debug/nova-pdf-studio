-- فحص توافق الجهاز قبل الدفع (قرار المالك 8 ديسمبر 2026): فيديو تجريبي محمي يُشغَّل قبل أي طلب دورة.
-- كل محاولة تُسجَّل (الجهاز والمتصفح والنتيجة والسبب)، وتُربط بالطلب الذي تلاها.
CREATE TABLE IF NOT EXISTS "device_compat_checks" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "order_id" uuid REFERENCES "orders"("id") ON DELETE SET NULL,
  "ua_hash" text NOT NULL,
  "user_agent" text NOT NULL,
  "passed" boolean NOT NULL,
  "reason" text,
  "play_seconds" numeric(6, 1),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "device_compat_user_idx" ON "device_compat_checks" ("user_id", "ua_hash", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "device_compat_order_idx" ON "device_compat_checks" ("order_id");
