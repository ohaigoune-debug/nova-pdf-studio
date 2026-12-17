/**
 * «Claude وحده» (قرار المالك 17 ديسمبر 2026): لا رد آلي إطلاقًا افتراضيًا، كل رسالة تنتظر Claude،
 * وClaude يجيب من قاعدة المعرفة المعتمدة (kb_entries) التي تصله عبر MCP.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { MemoryLedger } from '../src/ai/engine.js'
import { createDb, type Db } from '../src/db/index.js'
import { ingestEvents } from '../src/ingest.js'
import { CURATED_SEED } from '../src/kb/curated-seed.js'
import { listCurated, rankCurated, seedCurated, upsertCurated, validateCurated } from '../src/kb/curated.js'
import { dbCallLogger, makeBackend } from '../src/mcp/backend.js'
import { executeTool } from '../src/mcp/executor.js'
import type { PlatformClient } from '../src/platform/client.js'
import { processReply, replyMode, type WorkerDeps } from '../src/worker.js'

let db: Db
let modelCalls = 0
const platform: PlatformClient = { call: async () => ({}), grantStatus: async () => ({ verified: false, expiresAt: null }) }
const noModel = (async () => {
  modelCalls++
  throw new Error('no model in claude_only')
}) as unknown as typeof fetch
const deps = (now = new Date()): WorkerDeps => ({ db, platform, now: () => now, engine: { ledger: new MemoryLedger(), backend: makeBackend(db, platform), logger: dbCallLogger(db), keyFor: () => undefined, breakers: new Map(), fetchImpl: noModel } })
async function incoming(mid: string, text: string, user = 'U1') {
  await ingestEvents(db, [{ kind: 'message', channel: 'instagram', idempotencyKey: `instagram:msg:${mid}`, pageOrIgId: 'IG', senderId: user, text, attachments: [], at: new Date() }])
  const c = (await db.query<{ id: string }>(`SELECT id FROM conversations WHERE external_user_id=$1`, [user])).rows[0]!
  return { conversationId: c.id, idempotencyKey: `instagram:msg:${mid}` }
}
const call = (name: string, args: unknown) => executeTool(name, args, { caller: 'admin' }, makeBackend(db, platform), dbCallLogger(db), 'claude_mcp')
const outgoing = async () => (await db.query<{ n: number }>(`SELECT count(*)::int n FROM outbox`)).rows[0]!.n

beforeAll(async () => {
  db = await createDb('pglite://memory')
})
afterAll(async () => db.close())
beforeEach(async () => {
  modelCalls = 0
  await db.exec(`TRUNCATE conversations, messages, jobs, outbox, approvals, settings, inbound_events, mcp_calls, kb_entries CASCADE`)
  await seedCurated(db, CURATED_SEED)
})

describe('لا رد آلي: كل رسالة تنتظر Claude', () => {
  it('الوضع الافتراضي claude_only، و«auto» فقط بإعداد صريح', async () => {
    expect(await replyMode(db)).toBe('claude_only')
    await db.query(`INSERT INTO settings (key, value) VALUES ('reply.mode', '"auto"')`)
    expect(await replyMode(db)).toBe('auto')
  })

  it.each([
    ['تحية', 'السلام عليكم'],
    ['سؤال سعر', 'شحال سعر الدورة؟'],
    ['سؤال في قاعدة المعرفة', 'سلام استاذ الدورة على المباشر و لا حصص مسجلة'],
    ['سؤال درس', 'اشرحلي الاستعارة التصريحية'],
    ['طلب استرجاع', 'نحب نرجعولي دراهمي'],
    ['سؤال لا جواب له', 'كاش قروب تيليغرام؟']
  ])('%s ⇒ لا شيء يُرسل، والمحادثة في دفعة Claude', async (_k, text) => {
    const p = await incoming('m1', text)
    expect(await processReply(p, deps())).toBe('deferred_to_claude')
    expect(await outgoing()).toBe(0)
    expect(modelCalls).toBe(0)
    const batch = await call('get_review_batch', {})
    expect(batch.ok).toBe(true)
    const b = JSON.parse(batch.content)
    expect(b.conversations.map((c: { id: string }) => c.id)).toContain(p.conversationId)
    expect(b.rule).toContain('قاعدة المعرفة المعتمدة وحدها')
  })

  it('الإيقاف العام (kill_switch) لا يُسقط الرسالة: تبقى لـ Claude دون أي إرسال', async () => {
    await db.query(`INSERT INTO settings (key, value) VALUES ('kill_switch', 'true')`)
    const p = await incoming('m1', 'كيفاه نسجل؟')
    expect(await processReply(p, deps())).toBe('deferred_to_claude')
    expect(await outgoing()).toBe(0)
  })

  it('محادثة أوقفها المدير يدويًا لا تُعرض، ورسالة مكررة لا تُعالج مرتين', async () => {
    const p = await incoming('m1', 'كيفاه نسجل؟')
    await db.query(`UPDATE conversations SET auto_reply_paused=true`)
    expect(await processReply(p, deps())).toBe('skipped:PAUSED')
    await db.query(`UPDATE conversations SET auto_reply_paused=false`)
    expect(await processReply(p, deps())).toBe('deferred_to_claude')
    await db.query(`INSERT INTO messages (conversation_id, direction, author, idempotency_key, text) VALUES ($1,'out','bot',$2,'x')`, [p.conversationId, `bot:${p.idempotencyKey}`])
    expect(await processReply(p, deps())).toBe('skipped:DUPLICATE')
  })

  it('ردّ المدير بنفسه منذ قليل لا يُسقط رسالة التلميذ التالية: تُعرض على Claude', async () => {
    const p = await incoming('m1', 'وقتاش يوصلني الكتاب؟')
    await db.query(`UPDATE conversations SET human_took_over_at=now()`)
    expect(await processReply(p, deps())).toBe('deferred_to_claude')
  })
})

describe('قاعدة المعرفة المعتمدة', () => {
  it('البذرة صالحة: بلا أسعار ولا روابط، ومعرّفات فريدة، وأرقام الحصص كما كتبها المالك', async () => {
    for (const e of CURATED_SEED) expect(() => validateCurated(e)).not.toThrow()
    expect(new Set(CURATED_SEED.map((e) => e.slug)).size).toBe(CURATED_SEED.length)
    const live = CURATED_SEED.find((e) => e.slug === 'live-or-recorded')!
    for (const s of ['الفصل الأول مسجّلة', '10 حصص مباشرة و10 حصص مسجّلة', '8 حصص مباشرة و6 حصص مسجّلة', '18 حصة مباشرة و18 حصة مسجّلة']) expect(live.answer).toContain(s)
    expect(CURATED_SEED.find((e) => e.slug === 'no-discount')!.answer).toContain('لا يوجد تخفيض')
    expect(CURATED_SEED.find((e) => e.slug === 'alpha')!.answer).toContain('توقفنا عن العمل مع منصة ألفا')
  })

  it('الزرع عند الإقلاع لا يمسّ تعديلات المالك', async () => {
    await upsertCurated(db, [{ slug: 'no-discount', topic: 'الأسعار والعروض', title: 'هل يوجد تخفيض؟', answer: 'نص المالك المعدّل' }], 'owner')
    expect(await seedCurated(db, CURATED_SEED)).toBe(0)
    expect((await listCurated(db)).find((e) => e.slug === 'no-discount')!.answer).toBe('نص المالك المعدّل')
  })

  it('يرفض الأسعار والروابط في الجواب', () => {
    expect(() => validateCurated({ slug: 'x-1', topic: 't', title: 't', answer: 'السعر 2500 دج' })).toThrow(/PRICE/)
    expect(() => validateCurated({ slug: 'x-2', topic: 't', title: 't', answer: 'ادخل https://madrasadz.com/course/1' })).toThrow(/LINK/)
    expect(() => validateCurated({ slug: 'x-3', topic: 't', title: 't', answer: 'سجّل على madrasadz.com ثم «الكتب والدورات»' })).not.toThrow()
  })

  it.each([
    ['سلام استاذ الدورة على المباشر و لا حصص مسجلة', 'live-or-recorded'],
    ['كاش تخفيض؟', 'no-discount'],
    ['ماكاش مع ألفا؟', 'alpha'],
    ['نخلص في ccp', 'no-ccp'],
    ['كيفاه ندخل للزوم', 'live-sessions'],
    ['راني برا الجزائر', 'abroad']
  ])('«%s» ⇒ أول مدخل مقترح لـ Claude: %s', async (text, slug) => {
    const top = rankCurated(await listCurated(db), text, 3)
    expect(top[0]?.slug).toBe(slug)
  })

  it('get_review_batch يرفق لكل محادثة المداخل الأقرب، وget_knowledge_base يعيد القاعدة كاملة', async () => {
    const p = await incoming('m1', 'الدورة مباشرة ولا مسجلة؟')
    await processReply(p, deps())
    const b = JSON.parse((await call('get_review_batch', {})).content)
    const conv = b.conversations.find((c: { id: string }) => c.id === p.conversationId)
    expect(conv.knowledge[0].slug).toBe('live-or-recorded')
    expect(conv.knowledge[0].answer).toContain('18 حصة مباشرة')

    const all = JSON.parse((await call('get_knowledge_base', {})).content)
    expect(all.entries.length).toBe(CURATED_SEED.length)
    expect(all.topics).toContain('ألفا')
    const q = JSON.parse((await call('get_knowledge_base', { query: 'كاش تخفيض' })).content)
    expect(q.entries[0].slug).toBe('no-discount')
  })

  it('update_knowledge_base يضيف ويحدّث ويؤرشف، ويرفض جوابًا فيه سعر', async () => {
    const r = await call('update_knowledge_base', { entries: [{ slug: 'telegram-group', topic: 'التواصل', title: 'قروب تيليغرام', questions: ['كاش قروب تيليغرام'], answer: 'جواب اعتمده المالك' }], archive: ['abroad'] })
    expect(r.ok).toBe(true)
    expect(JSON.parse(r.content)).toEqual({ created: 1, updated: 0, archived: 1 })
    const slugs = (await listCurated(db)).map((e) => e.slug)
    expect(slugs).toContain('telegram-group')
    expect(slugs).not.toContain('abroad')
    const bad = await call('update_knowledge_base', { entries: [{ slug: 'p', topic: 't', title: 't', answer: 'بـ 6900 دج' }] })
    expect(bad.ok).toBe(false)
  })
})
