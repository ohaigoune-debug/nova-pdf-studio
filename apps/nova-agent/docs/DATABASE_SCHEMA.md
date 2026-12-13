# NOVA AGENT — مخطط قاعدة البيانات

قاعدة **منفصلة** `nova_agent` (PostgreSQL 16 + `pgvector` لقاعدة المعرفة)، استعلامات SQL مباشرة وهجرات مرقّمة في `src/db/migrations.ts` (المنفّذ فعلًا: conversations — تضم المراسِل —، messages، comments، inbound_events، jobs، outbox، approvals، mcp_calls، settings، audit_log، ai_usage، oauth_*). لا مفاتيح أجنبية نحو قاعدة المنصة: نخزّن معرّف التلميذ كنص مرجعي فقط بعد التحقق.

## الجداول

```
channels            id, kind('facebook'|'instagram'|'platform'), external_id(page/ig id) UNIQUE,
                    name, token_enc, token_status, auto_reply(bool), created_at

contacts            id, channel_id→channels, external_user_id, display_name, locale_guess,
                    platform_student_id NULL, first_seen_at, last_seen_at
                    UNIQUE(channel_id, external_user_id)

conversations       id, contact_id→contacts, status('open'|'waiting_human'|'resolved'|'closed'),
                    auto_reply_paused(bool), human_took_over_at, assigned_staff_id,
                    last_user_message_at, last_bot_reply_at, summary, tags text[], language,
                    lead_score, created_at, updated_at
                    INDEX(status, updated_at)

messages            id, conversation_id→conversations, direction('in'|'out'), author('user'|'bot'|'staff'),
                    external_id NULL, idempotency_key UNIQUE, text, attachments jsonb,
                    transcript NULL, tier NULL, provider NULL, tokens_in, tokens_out, cost_usd,
                    created_at
                    INDEX(conversation_id, created_at)

comments            id, channel_id, external_comment_id UNIQUE, post_id, from_external_id, text,
                    replied(bool), reply_external_id, created_at

inbound_events      id, idempotency_key UNIQUE, source('meta'|'platform'), payload jsonb,
                    received_at, processed_at NULL   -- سجل خام قصير الأجل (7 أيام)

jobs                id, type, payload jsonb, status('queued'|'running'|'done'|'dead'),
                    attempts, max_attempts, run_after, locked_at, locked_by, last_error, created_at
                    INDEX(status, run_after)          -- التقاط بـ FOR UPDATE SKIP LOCKED
                    -- 'dead' = Dead Letter Queue يظهر في اللوحة مع زر «إعادة»

outbox              id, idempotency_key UNIQUE, conversation_id, payload jsonb,
                    status('pending'|'sent'|'failed'), external_id, attempts, sent_at

verification_grants id, token_hash UNIQUE, conversation_id, platform_student_id NULL,
                    status('pending'|'granted'|'expired'|'revoked'), expires_at, granted_at

approvals           id, conversation_id NULL, action(SENSITIVE_ACTION), reason, details jsonb,
                    status('PENDING'|'APPROVED'|'REJECTED'|'EXECUTED'|'FAILED'),
                    requested_by('agent_auto'|staff id), decided_by, decided_at, executed_at,
                    execution_result jsonb, created_at

mcp_calls           id, tool, caller, caller_id, conversation_id NULL, input_redacted jsonb,
                    outcome('ok'|'denied'|'error'), deny_reason, duration_ms, created_at
                    INDEX(created_at), INDEX(tool, created_at)

kb_documents        id, title, kind('faq'|'policy'|'guide'|'lesson'|'url'), source_name, mime,
                    status('draft'|'approved'|'archived'), language, updated_by, updated_at
kb_chunks           id, document_id→kb_documents, ordinal, text, embedding vector(1024), tsv tsvector
                    INDEX hnsw(embedding), INDEX gin(tsv)   -- بحث هجين دلالي + نصي عربي

settings            key PRIMARY KEY, value jsonb, updated_by, updated_at
                    -- ai.providers, ai.routing, persona(قابل للتعديل), guards, escalation, kill_switch

staff               id, platform_user_id, role('staff'|'admin'), display_name, push_tokens jsonb
ai_usage            id, day, provider, tier, calls, tokens_in, tokens_out, cost_usd
                    UNIQUE(day, provider, tier)
daily_reports       day PRIMARY KEY, data jsonb, created_at
```

## ما يأتي من المنصة (قراءة عبر البوابة، لا نسخ)

الملف الشخصي، الاشتراك، الدورات، التقدم، الدروس، نتائج الاختبارات، الطلبات، الدفع، التوصيل، التذاكر — كلها من جداول المنصة الحالية (`students`, `course_enrollments`, `orders`, `online_payments`, `delivery_events`, `support_tickets`…) عبر `/api/v1/agent/*`. لا تُخزَّن في `nova_agent` إلا داخل نص المحادثة نفسها كما رآها التلميذ.

## الهجرات

`drizzle/` داخل `apps/nova-agent`، تُطبَّق عند الإقلاع على قاعدة `nova_agent` فقط. لا هجرة على قاعدة المنصة في هذا المشروع؛ البوابة في المنصة لا تحتاج جداول جديدة باستثناء `agent_verify_tokens` (المرحلة 2، فرع منفصل في المنصة).
