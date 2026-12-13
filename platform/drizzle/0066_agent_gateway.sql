-- بوابة Nova Agent (قراءة فقط): روابط التحقق من هوية التلميذ ومنع إعادة الطلبات الموقّعة (13 ديسمبر 2026)
CREATE TABLE IF NOT EXISTS "agent_verify_tokens" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "token_hash" text NOT NULL UNIQUE,
  "conversation_ref" text NOT NULL,
  "channel" text NOT NULL,
  "status" text DEFAULT 'PENDING' NOT NULL,
  "student_id" uuid REFERENCES "students"("id") ON DELETE CASCADE,
  "expires_at" timestamp with time zone NOT NULL,
  "granted_at" timestamp with time zone,
  "grant_expires_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "agent_verify_tokens_status_check" CHECK ("status" IN ('PENDING', 'GRANTED', 'EXPIRED', 'REVOKED')),
  CONSTRAINT "agent_verify_tokens_channel_check" CHECK ("channel" IN ('facebook', 'instagram', 'platform'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_verify_tokens_conv_idx" ON "agent_verify_tokens" ("conversation_ref", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_request_nonces" (
  "nonce" text PRIMARY KEY NOT NULL,
  "seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_request_nonces_seen_idx" ON "agent_request_nonces" ("seen_at");
