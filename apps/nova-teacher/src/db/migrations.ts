/** هجرات قاعدة nova_teacher — إضافة فقط، لا تعديل لهجرة منشورة. */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE settings (
    key text PRIMARY KEY,
    value jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE sync_state (
    id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    cursor jsonb,
    last_sync_at timestamptz,
    last_sync_ok boolean,
    last_error text
  );
  INSERT INTO sync_state (id) VALUES (1);

  -- سؤال = تعليق تلميذ تحت حصة في منصة مدرسة (comment_id فريد: لا يُستورد تعليق مرتين)
  CREATE TABLE questions (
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
    duplicate_of uuid REFERENCES questions(id) ON DELETE SET NULL,
    claimed_at timestamptz,
    claim_run bigint,
    flag_reason text,
    flag_note text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX questions_status_idx ON questions (status, platform_created_at);
  CREATE INDEX questions_dup_idx ON questions (content_id, student_ref, fingerprint);

  CREATE TABLE answers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    question_id uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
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
  -- جواب واحد حيّ لكل سؤال: منع تكرار الإجابات
  CREATE UNIQUE INDEX answers_live_uq ON answers (question_id) WHERE state IN ('draft','published','failed');
  CREATE INDEX answers_created_idx ON answers (created_at DESC);

  CREATE TABLE runs (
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
  CREATE INDEX runs_kind_idx ON runs (kind, started_at DESC);

  CREATE TABLE audit_log (
    id bigserial PRIMARY KEY,
    actor text NOT NULL,
    action text NOT NULL,
    details jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE mcp_calls (
    id bigserial PRIMARY KEY,
    tool text NOT NULL,
    outcome text NOT NULL,
    error text,
    duration_ms integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX mcp_calls_created_idx ON mcp_calls (created_at DESC);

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
  );
  CREATE TABLE admin_sessions (
    token_hash text PRIMARY KEY,
    expires_at timestamptz NOT NULL,
    last_used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )
  `,
  `
  ALTER TABLE questions ADD COLUMN has_image boolean NOT NULL DEFAULT false
  `
]
