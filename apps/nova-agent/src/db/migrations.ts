/** هجرات قاعدة nova_agent — إضافة فقط، لا تعديل لهجرة منشورة. */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE conversations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    channel text NOT NULL CHECK (channel IN ('facebook','instagram','platform')),
    page_id text NOT NULL,
    external_user_id text NOT NULL,
    display_name text,
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','waiting_human','resolved','closed')),
    auto_reply_paused boolean NOT NULL DEFAULT false,
    human_took_over_at timestamptz,
    assigned_staff text,
    needs_human boolean NOT NULL DEFAULT false,
    needs_human_reason text,
    awaiting_claude_since timestamptz,
    last_user_message_at timestamptz,
    last_bot_reply_at timestamptz,
    summary text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (channel, page_id, external_user_id)
  );
  CREATE INDEX conversations_queue_idx ON conversations (status, updated_at);

  CREATE TABLE messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    direction text NOT NULL CHECK (direction IN ('in','out')),
    author text NOT NULL CHECK (author IN ('user','bot','staff')),
    idempotency_key text UNIQUE,
    external_id text,
    text text,
    attachments jsonb NOT NULL DEFAULT '[]',
    provider text,
    tier text,
    tokens_in integer NOT NULL DEFAULT 0,
    tokens_out integer NOT NULL DEFAULT 0,
    cost_usd numeric(12,6) NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX messages_conv_idx ON messages (conversation_id, created_at);

  CREATE TABLE comments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    channel text NOT NULL,
    page_id text NOT NULL,
    external_comment_id text NOT NULL UNIQUE,
    post_id text,
    from_external_id text,
    text text NOT NULL,
    replied boolean NOT NULL DEFAULT false,
    reply_external_id text,
    created_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE inbound_events (
    id bigserial PRIMARY KEY,
    idempotency_key text NOT NULL UNIQUE,
    source text NOT NULL,
    payload jsonb NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(),
    processed_at timestamptz
  );

  CREATE TABLE jobs (
    id bigserial PRIMARY KEY,
    type text NOT NULL,
    payload jsonb NOT NULL,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','dead')),
    attempts integer NOT NULL DEFAULT 0,
    max_attempts integer NOT NULL DEFAULT 5,
    run_after timestamptz NOT NULL DEFAULT now(),
    locked_at timestamptz,
    locked_by text,
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX jobs_pick_idx ON jobs (status, run_after);

  CREATE TABLE outbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    idempotency_key text NOT NULL UNIQUE,
    conversation_id uuid REFERENCES conversations(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('message','comment_reply')),
    payload jsonb NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
    external_id text,
    attempts integer NOT NULL DEFAULT 0,
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    sent_at timestamptz
  );

  CREATE TABLE approvals (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
    action text NOT NULL,
    reason text NOT NULL,
    details jsonb NOT NULL DEFAULT '{}',
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','EXECUTED','FAILED')),
    requested_by text NOT NULL,
    decided_by text,
    decided_at timestamptz,
    executed_at timestamptz,
    execution_result jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX approvals_status_idx ON approvals (status, created_at);

  CREATE TABLE mcp_calls (
    id bigserial PRIMARY KEY,
    tool text NOT NULL,
    caller text NOT NULL,
    conversation_id text,
    provider_id text,
    input_redacted text,
    outcome text NOT NULL CHECK (outcome IN ('ok','denied','error')),
    deny_reason text,
    duration_ms integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX mcp_calls_time_idx ON mcp_calls (created_at);

  CREATE TABLE settings (
    key text PRIMARY KEY,
    value jsonb NOT NULL,
    updated_by text,
    updated_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE audit_log (
    id bigserial PRIMARY KEY,
    actor text NOT NULL,
    action text NOT NULL,
    details jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE ai_usage (
    day date NOT NULL,
    provider text NOT NULL,
    calls integer NOT NULL DEFAULT 0,
    tokens_in bigint NOT NULL DEFAULT 0,
    tokens_out bigint NOT NULL DEFAULT 0,
    cost_usd numeric(12,6) NOT NULL DEFAULT 0,
    PRIMARY KEY (day, provider)
  );

  CREATE TABLE oauth_clients (
    client_id text PRIMARY KEY,
    name text NOT NULL,
    redirect_uris jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE oauth_codes (
    code_hash text PRIMARY KEY,
    client_id text NOT NULL,
    redirect_uri text NOT NULL,
    challenge text NOT NULL,
    expires_at timestamptz NOT NULL
  );
  CREATE TABLE oauth_tokens (
    token_hash text PRIMARY KEY,
    kind text NOT NULL CHECK (kind IN ('access','refresh')),
    client_id text NOT NULL,
    expires_at timestamptz NOT NULL,
    last_used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )
  `,
  `
  CREATE TABLE admin_sessions (
    token_hash text PRIMARY KEY,
    expires_at timestamptz NOT NULL,
    last_used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE kb_documents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL DEFAULT 'faq' CHECK (kind IN ('faq','policy','guide','lesson','url','file')),
    title text NOT NULL,
    questions text,
    answer text,
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','archived')),
    source_name text,
    updated_by text,
    updated_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE kb_chunks (
    id bigserial PRIMARY KEY,
    document_id uuid NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
    ordinal integer NOT NULL,
    text text NOT NULL,
    norm text NOT NULL
  );
  CREATE INDEX kb_chunks_doc_idx ON kb_chunks (document_id);

  CREATE TABLE devices (
    apns_token text PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT now()
  )
  `,
  `ALTER TABLE devices ADD COLUMN env text NOT NULL DEFAULT 'production'`,
  `
  CREATE TABLE page_tokens (
    page_id text PRIMARY KEY,
    page_name text,
    ig_user_id text UNIQUE,
    token_enc text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  ALTER TABLE outbox ADD COLUMN last_attempt_at timestamptz;
  CREATE INDEX outbox_pending_idx ON outbox (status, created_at);
  ALTER TABLE conversations ADD COLUMN draft_text text;
  ALTER TABLE conversations ADD COLUMN draft_provider text;
  ALTER TABLE conversations ADD COLUMN draft_at timestamptz
  `,
  `
  CREATE TABLE tg_chats (
    chat_id text PRIMARY KEY,
    tg_user_id text NOT NULL,
    linked boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE tg_seen_updates (
    update_id bigint PRIMARY KEY,
    seen_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE tg_broadcasts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    text text NOT NULL,
    audience text NOT NULL,
    total integer NOT NULL DEFAULT 0,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE tg_outbox (
    id bigserial PRIMARY KEY,
    broadcast_id uuid NOT NULL REFERENCES tg_broadcasts(id) ON DELETE CASCADE,
    chat_id text NOT NULL,
    status text NOT NULL DEFAULT 'pending',
    attempts integer NOT NULL DEFAULT 0,
    error text,
    next_at timestamptz NOT NULL DEFAULT now(),
    sent_at timestamptz
  );
  CREATE INDEX tg_outbox_pending_idx ON tg_outbox (status, next_at)
    `,
  // 17 ديسمبر 2026: «أستاذ نوفا الذكي» مدموجًا في Nova Agent (كان تطبيق NOVA Teacher المستقل) — جداول teacher_* مستقلة
  `
  CREATE TABLE teacher_settings (
    key text PRIMARY KEY,
    value jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE teacher_sync_state (
    id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    cursor jsonb,
    last_sync_at timestamptz,
    last_sync_ok boolean,
    last_error text
  );
  INSERT INTO teacher_sync_state (id) VALUES (1);
  CREATE TABLE teacher_questions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    comment_id uuid NOT NULL UNIQUE,
    content_id uuid NOT NULL,
    lesson_slug text,
    lesson_title text NOT NULL,
    unit text,
    subject text,
    subject_code text,
    level text,
    stream text,
    course_id uuid,
    course_title text,
    student_ref text NOT NULL,
    student_level text,
    student_stream text,
    body text NOT NULL,
    fingerprint text NOT NULL,
    comment_status text,
    platform_created_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','in_progress','draft','answered','publish_failed','flagged','out_of_scope','ignored','duplicate','closed')),
    status_reason text,
    duplicate_of uuid REFERENCES teacher_questions(id) ON DELETE SET NULL,
    claimed_at timestamptz,
    claim_run bigint,
    flag_reason text,
    flag_note text,
    has_image boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX teacher_questions_status_idx ON teacher_questions (status, platform_created_at);
  CREATE INDEX teacher_questions_dup_idx ON teacher_questions (content_id, student_ref, fingerprint);
  CREATE TABLE teacher_answers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    question_id uuid NOT NULL REFERENCES teacher_questions(id) ON DELETE CASCADE,
    body text NOT NULL,
    author text NOT NULL DEFAULT 'NOVA_TEACHER' CHECK (author IN ('NOVA_TEACHER','TEACHER')),
    source text NOT NULL CHECK (source IN ('claude_mcp','claude_api','owner')),
    confidence text,
    basis text,
    state text NOT NULL CHECK (state IN ('draft','published','failed','deleted','superseded')),
    publish_error text,
    published_at timestamptz,
    edited_at timestamptz,
    run_id bigint,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX teacher_answers_live_uq ON teacher_answers (question_id) WHERE state IN ('draft','published','failed');
  CREATE INDEX teacher_answers_created_idx ON teacher_answers (created_at DESC);
  CREATE TABLE teacher_runs (
    id bigserial PRIMARY KEY,
    kind text NOT NULL CHECK (kind IN ('sync','claude_mcp','claude_api')),
    started_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    ok boolean,
    fetched integer NOT NULL DEFAULT 0,
    answered integer NOT NULL DEFAULT 0,
    flagged integer NOT NULL DEFAULT 0,
    skipped integer NOT NULL DEFAULT 0,
    error text
  );
  CREATE INDEX teacher_runs_kind_idx ON teacher_runs (kind, started_at DESC)
    `,
  // 17 ديسمبر: قاعدة المعرفة المعتمدة (أسئلة وأجوبة يعتمدها المالك) — يجيب منها Claude وحده عبر MCP
  `
  CREATE TABLE kb_entries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    slug text NOT NULL UNIQUE,
    topic text NOT NULL,
    title text NOT NULL,
    kind text NOT NULL DEFAULT 'answer' CHECK (kind IN ('answer','rule')),
    questions jsonb NOT NULL DEFAULT '[]',
    answer text NOT NULL,
    notes text,
    status text NOT NULL DEFAULT 'approved' CHECK (status IN ('approved','archived')),
    updated_by text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX kb_entries_topic_idx ON kb_entries (topic, slug)
  `,
  // 18 ديسمبر: الرد على التعليقات العامة — حالة كل تعليق، ونص المنشور (ذاكرة مؤقتة) ليُفهم السياق
  `
  ALTER TABLE comments ADD COLUMN parent_id text;
  ALTER TABLE comments ADD COLUMN from_name text;
  ALTER TABLE comments ADD COLUMN commented_at timestamptz;
  ALTER TABLE comments ADD COLUMN status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','queued','replied','skipped','failed'));
  ALTER TABLE comments ADD COLUMN reply_text text;
  ALTER TABLE comments ADD COLUMN reply_by text;
  ALTER TABLE comments ADD COLUMN skip_reason text;
  ALTER TABLE comments ADD COLUMN handled_at timestamptz;
  UPDATE comments SET status='replied', handled_at=now() WHERE replied;
  -- ما خُزّن قبل تفعيل الرد على التعليقات لا يُعرض للرد: لا نردّ على تعليقات قديمة دفعة واحدة
  UPDATE comments SET status='skipped', skip_reason='قبل تفعيل الرد على التعليقات', handled_at=now() WHERE status='new';
  CREATE INDEX comments_status_idx ON comments (status, created_at);
  CREATE TABLE comment_posts (
    post_id text PRIMARY KEY,
    channel text NOT NULL,
    page_id text NOT NULL,
    text text,
    permalink text,
    fetched_at timestamptz NOT NULL DEFAULT now()
  )
  `
]
