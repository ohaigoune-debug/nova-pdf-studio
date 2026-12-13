/**
 * رموز صفحات Meta: تُحفظ مشفّرة (AES-256-GCM) بمفتاح TOKEN_ENCRYPTION_KEY من البيئة.
 * الرمز لا يُطبع ولا يُسجَّل ولا يُعاد عبر أي واجهة؛ يُفك فقط لحظة الإرسال إلى Graph API.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { Db } from '../db/index.js'

export function keyFromEnv(b64: string | undefined): Buffer | null {
  if (!b64) return null
  const k = Buffer.from(b64, 'base64')
  return k.length === 32 ? k : null
}

export function encrypt(plain: string, key: Buffer): string {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':')
}

export function decrypt(blob: string, key: Buffer): string {
  const [v, iv, tag, enc] = blob.split(':')
  if (v !== 'v1' || !iv || !tag || !enc) throw new Error('TOKEN_FORMAT')
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'))
  d.setAuthTag(Buffer.from(tag, 'base64'))
  return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8')
}

export async function savePageToken(db: Db, key: Buffer, p: { pageId: string; pageName: string | null; igUserId: string | null; token: string }) {
  // حساب إنستغرام واحد لا يُربط بصفحتين
  if (p.igUserId) await db.query(`UPDATE page_tokens SET ig_user_id=NULL WHERE ig_user_id=$1 AND page_id<>$2`, [p.igUserId, p.pageId])
  await db.query(
    `INSERT INTO page_tokens (page_id, page_name, ig_user_id, token_enc) VALUES ($1,$2,$3,$4)
     ON CONFLICT (page_id) DO UPDATE SET page_name=$2, ig_user_id=$3, token_enc=$4, updated_at=now()`,
    [p.pageId, p.pageName, p.igUserId, encrypt(p.token, key)]
  )
}

/** الرمز المناسب لمالك المحادثة: صفحة فيسبوك بمعرّفها، أو حساب إنستغرام بالصفحة المربوطة به */
export async function tokenFor(db: Db, key: Buffer, channel: string, ownerId: string): Promise<string | null> {
  const col = channel === 'instagram' ? 'ig_user_id' : 'page_id'
  const r = await db.query<{ token_enc: string }>(`SELECT token_enc FROM page_tokens WHERE ${col}=$1`, [ownerId])
  return r.rows[0] ? decrypt(r.rows[0].token_enc, key) : null
}

/** للعرض فقط: لا رموز */
export async function listPages(db: Db) {
  return (await db.query<{ page_id: string; page_name: string | null; ig_user_id: string | null; updated_at: Date }>(`SELECT page_id, page_name, ig_user_id, updated_at FROM page_tokens ORDER BY page_name`)).rows
}
