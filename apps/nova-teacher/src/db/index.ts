/**
 * قاعدة nova_teacher المستقلة. واجهة صغيرة واحدة فوق pg (الإنتاج) أو PGlite (الاختبارات والتطوير)،
 * بلا ORM: الاستعلامات قليلة وواضحة، والهجرات SQL مرقّمة تُطبَّق عند الإقلاع.
 */
import { MIGRATIONS } from './migrations.js'

export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>
  exec(sql: string): Promise<void>
  close(): Promise<void>
  kind: 'pg' | 'pglite'
}

export async function createDb(url: string): Promise<Db> {
  let db: Db
  if (url.startsWith('pglite://')) {
    const { PGlite } = await import('@electric-sql/pglite')
    const path = url.slice('pglite://'.length)
    const lite = path === 'memory' ? new PGlite() : new PGlite(path)
    db = {
      kind: 'pglite',
      query: async <T,>(sql: string, params: unknown[] = []) => ({ rows: (await lite.query<T>(sql, params)).rows }),
      exec: async (sql) => void (await lite.exec(sql)),
      close: () => lite.close()
    }
  } else {
    const { default: pg } = await import('pg')
    const pool = new pg.Pool({ connectionString: url, max: 8 })
    db = {
      kind: 'pg',
      query: async <T,>(sql: string, params: unknown[] = []) => ({ rows: (await pool.query(sql, params)).rows as T[] }),
      exec: async (sql) => void (await pool.query(sql)),
      close: () => pool.end()
    }
  }
  await migrate(db)
  return db
}

export async function migrate(db: Db): Promise<void> {
  await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())')
  const done = new Set((await db.query<{ id: number }>('SELECT id FROM schema_migrations')).rows.map((r) => r.id))
  for (const [i, sql] of MIGRATIONS.entries()) {
    if (done.has(i + 1)) continue
    await db.exec(`BEGIN; ${sql}; INSERT INTO schema_migrations (id) VALUES (${i + 1}); COMMIT;`)
  }
}
