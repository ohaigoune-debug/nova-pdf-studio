import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createDb, type Db } from '../src/db/index.js'
import { ingestEvents } from '../src/ingest.js'
import { COMMENT_RULE, makeBackend, publicReplyProblem } from '../src/mcp/backend.js'
import { executeTool, type CallLogger } from '../src/mcp/executor.js'
import { makePostLookup } from '../src/meta/posts.js'
import { sendPending } from '../src/meta/sender.js'
import { savePageToken } from '../src/meta/tokens.js'
import { parseWebhook, type InboundEvent } from '../src/meta/webhook.js'
import type { PlatformClient } from '../src/platform/client.js'

let db: Db
const key = randomBytes(32)
const platform = { call: async () => ({}), grantStatus: async () => ({ verified: false, expiresAt: null }) } as unknown as PlatformClient
const logger: CallLogger = { log() {} }

/** Graph وهمي: GET = نص المنشور، POST = نشر الرد */
let graphCalls: { method: string; url: string; body: any }[] = []
let postResponse: () => Response = () => new Response(JSON.stringify({ id: 'REPLY-1' }))
let captionResponse: (url: string) => Response = () => new Response(JSON.stringify({ caption: 'ملخّص الصور البيانية 📌 راسلنا على 0550808122', permalink: 'https://www.instagram.com/p/x/' }))
const fakeFetch = (async (url: string, init: RequestInit = {}) => {
  const method = init.method ?? 'GET'
  graphCalls.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : null })
  return method === 'POST' ? postResponse() : captionResponse(url)
}) as unknown as typeof fetch

const backend = () => makeBackend(db, platform, { postInfo: makePostLookup({ db, key, fetchImpl: fakeFetch }) })
const call = async (name: string, args: unknown = {}) => {
  const r = await executeTool(name, args, { caller: 'admin' }, backend(), logger, 'claude_mcp')
  return { ok: r.ok, data: JSON.parse(r.content) }
}
const comment = (commentId: string, text: string, extra: Partial<Extract<InboundEvent, { kind: 'comment' }>> = {}): InboundEvent => ({
  kind: 'comment',
  channel: 'instagram',
  idempotencyKey: `instagram:comment:${commentId}`,
  pageOrIgId: 'IG1',
  commentId,
  postId: '17900000000000001',
  parentId: null,
  fromId: 'U1',
  fromName: 'amine_dz',
  text,
  at: new Date(),
  ...extra
})
const statusOf = async (id: string) => (await db.query<{ status: string }>(`SELECT status FROM comments WHERE external_comment_id=$1`, [id])).rows[0]?.status

beforeAll(async () => {
  db = await createDb('pglite://memory')
}, 60_000)
afterAll(async () => db.close())
beforeEach(async () => {
  graphCalls = []
  postResponse = () => new Response(JSON.stringify({ id: 'REPLY-1' }))
  await db.exec(`TRUNCATE comments, comment_posts, outbox, inbound_events, page_tokens CASCADE`)
  await savePageToken(db, key, { pageId: 'P1', pageName: 'الأستاذ حيقون اسامة', igUserId: 'IG1', token: 'TOKEN-P1-xxxxxxxxxxxxxxxxxxxxxxxx' })
})

describe('تفكيك تعليقات Meta', () => {
  it('فيسبوك: تعليق مباشر بلا أب، والرد على تعليق له أب، والاسم الظاهر محفوظ', () => {
    const ev = parseWebhook(
      {
        object: 'page',
        entry: [
          {
            id: 'P1',
            changes: [
              { field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'P1_10', post_id: 'P1_9', parent_id: 'P1_9', from: { id: 'U2', name: 'أمين بن علي' }, message: 'بكم الدورة؟', created_time: 1766000000 } },
              { field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'P1_11', post_id: 'P1_9', parent_id: 'P1_10', from: { id: 'U3', name: 'سارة' }, message: 'وأنا أيضًا', created_time: 1766000001 } },
              { field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'P1_12', post_id: 'P1_9', parent_id: 'P1_10', from: { id: 'P1', name: 'الصفحة' }, message: 'ردّنا', created_time: 1766000002 } }
            ]
          }
        ]
      },
      '123'
    ) as Extract<InboundEvent, { kind: 'comment' }>[]
    expect(ev.map((e) => [e.commentId, e.parentId, e.fromName])).toEqual([
      ['P1_10', null, 'أمين بن علي'],
      ['P1_11', 'P1_10', 'سارة']
    ])
  })
  it('إنستغرام: اسم المستخدم ومعرّف المنشور من media', () => {
    const ev = parseWebhook({ object: 'instagram', entry: [{ id: 'IG1', time: 1766000000, changes: [{ field: 'comments', value: { id: 'C9', text: 'شكرا أستاذ', from: { id: 'U7', username: 'lina.bac' }, media: { id: '17900000000000001' }, parent_id: 'C8' } }] }] }, '123') as Extract<InboundEvent, { kind: 'comment' }>[]
    expect(ev[0]).toMatchObject({ channel: 'instagram', commentId: 'C9', postId: '17900000000000001', parentId: 'C8', fromName: 'lina.bac', text: 'شكرا أستاذ' })
  })
})

describe('قائمة التعليقات المنتظرة', () => {
  it('تعرض الجديد فقط، مع نص المنشور منقّى ويُجلب مرة واحدة', async () => {
    await ingestEvents(db, [comment('C1', 'بكم الاشتراك السنوي؟ رقمي 0661234567'), comment('C2', 'شكرا'), comment('C3', '', { postId: null })])
    const r = await call('list_pending_comments')
    expect(r.ok).toBe(true)
    expect(r.data.rule).toBe(COMMENT_RULE)
    expect(r.data.pending).toBe(3)
    expect(r.data.comments.map((c: any) => c.commentId)).toEqual(['C1', 'C2', 'C3'])
    const c1 = r.data.comments[0]
    expect(c1).toMatchObject({ channel: 'instagram', account: 'الأستاذ حيقون اسامة', from: 'amine_dz', isReply: false, underOurReply: false })
    expect(c1.text).not.toContain('0661234567') // الهاتف الذي كتبه صاحب التعليق لا يصل للنموذج كاملًا
    expect(c1.postText).toContain('ملخّص الصور البيانية')
    expect(c1.postText).not.toContain('0550808122')
    expect(r.data.comments[2]).toMatchObject({ postText: null, text: '(بلا نص)' })
    expect(graphCalls.filter((g) => g.method === 'GET')).toHaveLength(1)
    expect(graphCalls[0]!.url).toContain('/17900000000000001?fields=caption,permalink')
    expect(graphCalls[0]!.url).not.toContain('TOKEN')
    await call('list_pending_comments')
    expect(graphCalls.filter((g) => g.method === 'GET')).toHaveLength(1) // من الذاكرة المؤقتة
  })
  it('فشل جلب المنشور لا يُسقط التعليق', async () => {
    const before = captionResponse
    captionResponse = () => new Response(JSON.stringify({ error: { code: 10 } }), { status: 403 })
    await ingestEvents(db, [comment('C1', 'سؤال')])
    const r = await call('list_pending_comments')
    captionResponse = before
    expect(r.data.comments[0]).toMatchObject({ commentId: 'C1', postText: null })
  })
  it('التعليق القديم خارج النافذة لا يُعرض، والفلترة بالقناة تعمل', async () => {
    await ingestEvents(db, [comment('C1', 'قديم'), comment('C2', 'جديد'), comment('F1', 'فيسبوك', { channel: 'facebook', pageOrIgId: 'P1', idempotencyKey: 'facebook:comment:F1', postId: 'P1_9' })])
    await db.query(`UPDATE comments SET created_at = now() - interval '3 days' WHERE external_comment_id='C1'`)
    expect((await call('list_pending_comments')).data.comments.map((c: any) => c.commentId)).toEqual(['C2', 'F1'])
    expect((await call('list_pending_comments', { channel: 'facebook' })).data.comments.map((c: any) => c.commentId)).toEqual(['F1'])
    expect((await call('list_pending_comments', { sinceHours: 168 })).data.pending).toBe(3)
  })
})

describe('الرد على التعليقات بالدفعة', () => {
  it('ردّ وتجاهل ورفض في نداء واحد، ثم النشر على Graph وتحديث الحالة', async () => {
    await ingestEvents(db, [comment('C1', 'بكم؟'), comment('C2', '@friend'), comment('C3', 'واش من رقم؟'), comment('C4', 'وين نسجل؟'), comment('C5', 'سؤال')])
    const r = await call('reply_comments_batch', {
      replies: [
        { commentId: 'C1', text: 'مرحبا 🌷 الاشتراك السنوي بـ6900 دج مع الكتاب، والتسجيل من madrasadz.com' },
        { commentId: 'C2', skip: true, reason: 'إشارة إلى صديق فقط' },
        { commentId: 'C3', text: 'اتصل بنا على 0550808122' },
        { commentId: 'C4', text: 'سجّل من هنا https://madrasadz.com/register' },
        { commentId: 'C5', text: 'التلميذ يسأل عن شيء غير موجود في الأدوات' },
        { commentId: 'NOPE', text: 'مرحبا' }
      ]
    })
    expect(r.data).toEqual({
      queued: 1,
      skipped: 1,
      failed: [
        { commentId: 'C3', error: 'PERSONAL_DATA_IN_PUBLIC_REPLY' },
        { commentId: 'C4', error: 'LINK_IN_PUBLIC_REPLY' },
        { commentId: 'C5', error: 'INTERNAL_NOTE_NOT_SENT' },
        { commentId: 'NOPE', error: 'NOT_FOUND' }
      ]
    })
    expect(await statusOf('C1')).toBe('queued')
    expect(await statusOf('C2')).toBe('skipped')
    expect(await statusOf('C3')).toBe('new')
    // المعالَج لا يعود في القائمة، والمرفوض يبقى لمحاولة ثانية
    expect((await call('list_pending_comments')).data.comments.map((c: any) => c.commentId)).toEqual(['C3', 'C4', 'C5'])
    // لا ردّ ثانٍ على التعليق نفسه
    expect((await call('reply_comments_batch', { replies: [{ commentId: 'C1', text: 'رد آخر' }] })).data.failed).toEqual([{ commentId: 'C1', error: 'ALREADY_HANDLED' }])

    graphCalls = []
    expect(await sendPending({ db, key, fetchImpl: fakeFetch })).toEqual({ sent: 1, failed: 0, retried: 0 })
    expect(graphCalls).toHaveLength(1)
    expect(graphCalls[0]!.url).toMatch(/\/C1\/replies$/)
    expect(graphCalls[0]!.body).toEqual({ message: 'مرحبا 🌷 الاشتراك السنوي بـ6900 دج مع الكتاب، والتسجيل من madrasadz.com' })
    expect((await db.query<any>(`SELECT status, replied, reply_external_id, reply_by FROM comments WHERE external_comment_id='C1'`)).rows[0]).toEqual({ status: 'replied', replied: true, reply_external_id: 'REPLY-1', reply_by: 'admin' })
  })
  it('ردّنا العائد من Meta لا يُخزَّن كتعليق جديد (لا يردّ الوكيل على نفسه)', async () => {
    await ingestEvents(db, [comment('C1', 'بكم؟')])
    await call('reply_comments_batch', { replies: [{ commentId: 'C1', text: 'مرحبا 🌷 راسلنا في الخاص' }] })
    // (أ) يصل قبل أن يُحفظ معرّف الرد: يُعرف بنصّه تحت التعليق الأب
    await ingestEvents(db, [comment('ECHO-A', 'مرحبا 🌷 راسلنا في الخاص', { parentId: 'C1', fromId: 'IG-OTHER-ID', fromName: 'prof_haigoune' })])
    await sendPending({ db, key, fetchImpl: fakeFetch })
    // (ب) يصل بعد الإرسال: يُعرف بمعرّفه
    await ingestEvents(db, [comment('REPLY-1', 'نص مختلف', { parentId: 'C1', fromId: 'IG-OTHER-ID' })])
    expect((await db.query<any>(`SELECT external_comment_id FROM comments ORDER BY 1`)).rows.map((x) => x.external_comment_id)).toEqual(['C1'])
    expect((await db.query<any>(`SELECT count(*)::int n FROM inbound_events WHERE processed_at IS NULL`)).rows[0].n).toBe(0)
    // تعليق تلميذ تحت ردّنا يُخزَّن ويُعلَّم underOurReply
    await ingestEvents(db, [comment('C2', 'شكرا', { parentId: 'REPLY-1', fromId: 'U1' })])
    expect((await call('list_pending_comments')).data.comments[0]).toMatchObject({ commentId: 'C2', isReply: true, underOurReply: true })
  })
  it('فشل دائم في النشر ⇒ التعليق «فشل» لا «في الإرسال»', async () => {
    await ingestEvents(db, [comment('C1', 'بكم؟')])
    await call('reply_comments_batch', { replies: [{ commentId: 'C1', text: 'مرحبا' }] })
    postResponse = () => new Response(JSON.stringify({ error: { message: 'no permission', code: 10 } }), { status: 403 })
    expect(await sendPending({ db, key, fetchImpl: fakeFetch })).toEqual({ sent: 0, failed: 1, retried: 0 })
    expect(await statusOf('C1')).toBe('failed')
  })
  it('reply_to_comment القديمة تعلّم التعليق أيضًا', async () => {
    await ingestEvents(db, [comment('C1', 'بكم؟')])
    expect((await call('reply_to_comment', { commentId: 'C1', text: 'مرحبا' })).ok).toBe(true)
    expect(await statusOf('C1')).toBe('queued')
  })
  it('ما يصلح ردًّا علنيًا وما لا يصلح', () => {
    expect(publicReplyProblem('مرحبا 🌷 التسجيل من madrasadz.com ثم «الكتب والدورات»')).toBeNull()
    expect(publicReplyProblem('راسلنا على contact@madrasadz.com')).toBe('PERSONAL_DATA_IN_PUBLIC_REPLY')
    expect(publicReplyProblem('www.madrasadz.com')).toBe('LINK_IN_PUBLIC_REPLY')
  })
})

describe('هجرة التعليقات', () => {
  it('ما خُزّن قبل التفعيل لا يُعرض للرد', async () => {
    const fresh = await createDb('pglite://memory')
    // نحاكي قاعدة قديمة: نعيد الأعمدة لحالتها ثم نعيد تطبيق الهجرة الأخيرة
    const { MIGRATIONS } = await import('../src/db/migrations.js')
    await fresh.exec(`DROP TABLE comment_posts; DROP INDEX comments_status_idx; ALTER TABLE comments DROP COLUMN parent_id, DROP COLUMN from_name, DROP COLUMN commented_at, DROP COLUMN status, DROP COLUMN reply_text, DROP COLUMN reply_by, DROP COLUMN skip_reason, DROP COLUMN handled_at`)
    await fresh.query(`INSERT INTO comments (channel, page_id, external_comment_id, text, replied) VALUES ('instagram','IG1','OLD1','قديم',false),('instagram','IG1','OLD2','أُجيب',true)`)
    await fresh.exec(MIGRATIONS[MIGRATIONS.length - 1]!)
    expect((await fresh.query<any>(`SELECT external_comment_id id, status FROM comments ORDER BY 1`)).rows).toEqual([
      { id: 'OLD1', status: 'skipped' },
      { id: 'OLD2', status: 'replied' }
    ])
    await fresh.close()
  })
})
