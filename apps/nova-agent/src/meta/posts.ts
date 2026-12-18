/**
 * نص المنشور الذي كُتب تحته التعليق — ليفهم Claude السياق قبل أن يردّ علنًا.
 * يُجلب من Graph برمز الصفحة مرة واحدة ثم يُحفظ في comment_posts.
 * فشل الجلب لا يمنع عرض التعليق: يُعرض بلا نص المنشور، ويُعاد الجلب بعد ساعة.
 */
import type { Db } from '../db/index.js'
import { tokenFor } from './tokens.js'

export interface PostInfo {
  text: string | null
  permalink: string | null
}

export type PostLookup = (channel: string, pageId: string, postId: string) => Promise<PostInfo | null>

export interface PostLookupDeps {
  db: Db
  key: Buffer | null
  graphVersion?: string
  fetchImpl?: typeof fetch
}

/** معرّفات Graph أرقام (وشرطة سفلية في منشورات فيسبوك): لا يدخل الرابط أي نص آخر */
const GRAPH_ID = /^[0-9]+(_[0-9]+)?$/

export function makePostLookup(deps: PostLookupDeps): PostLookup {
  return async (channel, pageId, postId) => {
    if (!deps.key || !GRAPH_ID.test(postId)) return null
    const token = await tokenFor(deps.db, deps.key, channel, pageId)
    if (!token) return null
    const fields = channel === 'instagram' ? 'caption,permalink' : 'message,permalink_url'
    const f = deps.fetchImpl ?? fetch
    const res = await f(`https://graph.facebook.com/${deps.graphVersion ?? 'v23.0'}/${postId}?fields=${fields}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8_000)
    })
    const json = (await res.json().catch(() => null)) as { caption?: string; message?: string; permalink?: string; permalink_url?: string; error?: unknown } | null
    if (!res.ok || !json || json.error) return null
    return { text: json.caption ?? json.message ?? null, permalink: json.permalink ?? json.permalink_url ?? null }
  }
}

/** من الذاكرة المؤقتة، وإلا من Graph (إن سُمح بالجلب في هذا النداء) */
export async function postContext(db: Db, lookup: PostLookup | undefined, channel: string, pageId: string, postId: string, mayFetch: boolean): Promise<{ info: PostInfo | null; fetched: boolean }> {
  const cached = (await db.query<{ text: string | null; permalink: string | null; stale: boolean }>(`SELECT text, permalink, (text IS NULL AND fetched_at < now() - interval '1 hour') stale FROM comment_posts WHERE post_id=$1`, [postId])).rows[0]
  if (cached && !cached.stale) return { info: { text: cached.text, permalink: cached.permalink }, fetched: false }
  if (!lookup || !mayFetch) return { info: cached ? { text: cached.text, permalink: cached.permalink } : null, fetched: false }
  let info: PostInfo | null = null
  try {
    info = await lookup(channel, pageId, postId)
  } catch {
    info = null
  }
  await db.query(
    `INSERT INTO comment_posts (post_id, channel, page_id, text, permalink) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (post_id) DO UPDATE SET text=$4, permalink=$5, fetched_at=now()`,
    [postId, channel, pageId, info?.text ?? null, info?.permalink ?? null]
  )
  return { info, fetched: true }
}
