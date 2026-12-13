// قاعدة بيانات SQLite المدمجة في Node (بلا مكتبات خارجية)
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

mkdirSync(config.dataDir, { recursive: true });
mkdirSync(path.join(config.dataDir, 'media'), { recursive: true });

export const db = new DatabaseSync(path.join(config.dataDir, 'nova.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,              -- fb:<page_id> أو ig:<ig_user_id>
  platform TEXT NOT NULL,           -- facebook | instagram
  remote_id TEXT NOT NULL,
  page_id TEXT NOT NULL,            -- صفحة فيسبوك المرتبطة (لإنستغرام أيضًا)
  name TEXT NOT NULL,
  username TEXT,
  picture_url TEXT,
  token_enc TEXT NOT NULL,          -- رمز الصفحة مشفّرًا
  status TEXT NOT NULL DEFAULT 'ok',-- ok | needs_reconnect
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS meta_user (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  fb_user_id TEXT, name TEXT, token_enc TEXT, expires_at INTEGER, updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,               -- image | video
  file TEXT NOT NULL,               -- اسم عشوائي غير قابل للتخمين
  thumb TEXT,
  mime TEXT, size INTEGER, width INTEGER, height INTEGER, duration REAL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  caption TEXT NOT NULL DEFAULT '',
  media_id TEXT REFERENCES media(id),
  publish_at INTEGER NOT NULL,      -- ms
  status TEXT NOT NULL,             -- scheduled | publishing | published | partial | failed
  notified INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_posts_due ON posts(status, publish_at);
CREATE TABLE IF NOT EXISTS post_targets (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | sending | processing | published | failed
  container_id TEXT,
  remote_id TEXT,
  permalink TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_check_at INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_targets_post ON post_targets(post_id);
CREATE TABLE IF NOT EXISTS devices (
  token TEXT PRIMARY KEY, env TEXT NOT NULL DEFAULT 'production', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY, expires_at INTEGER NOT NULL
);
`);

// ترقيات المخطط (آمنة للتشغيل عدة مرات)
const postCols = db.prepare('PRAGMA table_info(posts)').all().map(c => c.name);
if (!postCols.includes('format')) db.exec(`ALTER TABLE posts ADD COLUMN format TEXT NOT NULL DEFAULT 'feed'`); // feed | story
if (!postCols.includes('media_ids')) db.exec(`ALTER TABLE posts ADD COLUMN media_ids TEXT`); // كاروسيل: مصفوفة JSON بكل الصور بالترتيب
if (!postCols.includes('source')) db.exec(`ALTER TABLE posts ADD COLUMN source TEXT NOT NULL DEFAULT 'app'`); // app | claude

db.exec(`
CREATE TABLE IF NOT EXISTS designs (
  id TEXT PRIMARY KEY,
  media_id TEXT NOT NULL REFERENCES media(id),
  name TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'chatgpt',  -- chatgpt | claude | drive | app
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | approved | rejected | used
  note TEXT,
  drive_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_designs_status ON designs(status, created_at);
CREATE TABLE IF NOT EXISTS mcp_clients (
  client_id TEXT PRIMARY KEY, name TEXT, redirect_uris TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_codes (
  code_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL,
  challenge TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_tokens (
  token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL, client_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
);
`);

export const now = () => Date.now();

export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}
