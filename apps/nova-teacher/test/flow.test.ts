import { beforeEach, describe, expect, it } from 'vitest'
import { classify } from '../src/core/classify.js'
import { claimPending, flagQuestion, statistics, submitAnswer, TeacherError } from '../src/core/questions.js'
import { saveSettings } from '../src/core/settings.js'
import { syncOnce } from '../src/core/sync.js'
import { createDb, type Db } from '../src/db/index.js'
import { runApiBatch } from '../src/engines/claude-api.js'
import { callTool } from '../src/mcp/server.js'
import { fakePlatform } from './fake-platform.js'

const GOOD = 'التشبيه البليغ يُذكر فيه المشبه والمشبه به فقط، أما الاستعارة فيُحذف فيها أحد الطرفين.'
let db: Db
let p: ReturnType<typeof fakePlatform>
const tool = async (name: string, args: unknown = {}) => {
  const r = await callTool(db, p.client, name, args)
  return { ok: r.ok, data: JSON.parse(r.content) }
}
async function expectCode(fn: () => Promise<unknown>, code: string) {
  await expect(fn()).rejects.toSatisfy((e) => e instanceof TeacherError && e.code === code)
}

beforeEach(async () => {
  db = await createDb('pglite://memory')
  p = fakePlatform()
})

describe('التصنيف الأولي', () => {
  it('الشكر والدعاء والرموز ليست أسئلة؛ الاستفهام سؤال؛ الملتبس يمرّ إلى Claude', () => {
    for (const s of ['شكرا أستاذ', 'بارك الله فيك يا دكتور', 'ربي يحفظك', '👍👍', 'ما شاء الله عليك', 'merci beaucoup']) expect(classify(s), s).toBe('not_question')
    for (const s of ['ما الفرق بين التشبيه والاستعارة؟', 'كيفاش نعرب كأن', 'علاش حذف المشبه', 'أعرب الجملة الثانية', 'شكرا أستاذ، لكن هل الكناية صورة بيانية؟', 'pourquoi la métaphore']) expect(classify(s), s).toBe('question')
    expect(classify('الصورة في البيت الثالث استعارة مكنية')).toBe('uncertain')
  })
})

describe('المزامنة', () => {
  it('تستورد مرة واحدة، تتجاهل غير الأسئلة، تكتشف التكرار، وتحترم نطاق المواد', async () => {
    p.add('ما الفرق بين التشبيه البليغ والاستعارة؟')
    p.add('شكرا أستاذ 🌹')
    p.add('ما الفرق بين التشبيه البليغ و الاستعارة ؟؟')
    p.add('ما الفرق بين التشبيه البليغ والاستعارة؟', { student: 'sara' })
    p.add('كيف أحسب نهاية الدالة الأسية؟', { lesson: 'B' })
    await saveSettings(db, { scopeMode: 'selected', allowedSubjects: ['ARABIC'] })
    const r = await syncOnce(db, p.client)
    expect(r).toMatchObject({ fetched: 5, inserted: 2, ignored: 1, duplicates: 1, outOfScope: 1 })
    expect((await syncOnce(db, p.client)).fetched).toBe(0)
    const s = await statistics(db)
    expect(s).toMatchObject({ total: 5, waiting: 2, needsTeacher: 1, ignored: 2 })
  })

  it('التعليق الذي ردّ عليه الأستاذ لا يُستورد للإجابة؛ وردّه اللاحق أو رفضه يغلق السؤال', async () => {
    const a = p.add('هل الكناية صورة بيانية؟')
    const b = p.add('كيف أميّز المجاز المرسل؟')
    await syncOnce(db, p.client)
    p.teacherReplies(a.commentId, 'نعم')
    b.status = 'REJECTED'
    const r = await syncOnce(db, p.client)
    expect(r.closed).toBe(2)
    expect((await statistics(db)).waiting).toBe(0)
  })
})

describe('أدوات MCP', () => {
  it('get_pending_questions يحجز الدفعة فلا يُسلَّم السؤال مرتين، ويرفق القواعد وتعليمات الأستاذ', async () => {
    p.add('ما الفرق بين التشبيه البليغ والاستعارة؟')
    await saveSettings(db, { teachingGuide: 'التزم بمصطلحات الكتاب المدرسي.' })
    await syncOnce(db, p.client)
    const r1 = await tool('get_pending_questions', { limit: 10 })
    expect(r1.data.count).toBe(1)
    expect(r1.data.teacherGuide).toContain('الكتاب المدرسي')
    expect(r1.data.rules.length).toBeGreaterThan(5)
    expect(r1.data.questions[0].lesson.subject).toBe('اللغة العربية')
    expect(JSON.stringify(r1.data)).not.toMatch(/comment_id|commentId/)
    expect((await tool('get_pending_questions')).data.count).toBe(0)
    const ctx = await tool('get_question_context', { questionId: r1.data.questions[0].questionId })
    expect(ctx.data.lessonContext.summary).toContain('التشبيه')
    const st = await tool('get_student_context', { questionId: r1.data.questions[0].questionId })
    expect(Object.keys(st.data).sort()).toEqual(['level', 'questionId', 'questionsInThisLesson', 'stream', 'studentRef'])
  })

  it('وضع المسودات: الإجابة تنتظر الاعتماد ولا تُنشر؛ الإجابة الثانية مرفوضة؛ عدم اليقين مرفوض', async () => {
    p.add('ما الفرق بين التشبيه البليغ والاستعارة؟')
    p.add('هل الكناية من الصور البيانية؟')
    await syncOnce(db, p.client)
    const [q1, q2] = (await tool('get_pending_questions')).data.questions
    const a = await tool('submit_answer', { questionId: q1.questionId, answer: GOOD, confidence: 'high', basis: 'ملخص الصورة البيانية' })
    expect(a.data.state).toBe('draft')
    expect(p.calls.some((c) => c.tool === 'publish_reply')).toBe(false)
    const again = await tool('submit_answer', { questionId: q1.questionId, answer: GOOD, confidence: 'high', basis: 'ملخص' })
    expect(again).toMatchObject({ ok: false, data: { error: 'ALREADY_ANSWERED' } })
    const unsure = await tool('submit_answer', { questionId: q2.questionId, answer: 'لست متأكدًا لكن ربما تكون الكناية صورة بيانية.', confidence: 'medium', basis: 'ملخص' })
    expect(unsure.data.error).toBe('UNSURE_ANSWER')
    const bad = await tool('submit_answer', { questionId: q2.questionId, answer: 'قصير', confidence: 'high', basis: 'x' })
    expect(bad.data.error).toBe('INVALID_INPUT')
  })

  it('النشر التلقائي + الدفعة: إجابة تُنشر باسم الأستاذ الذكي، وإحالة، و«ليس سؤالًا»، في نداء واحد', async () => {
    await saveSettings(db, { autoPublish: true })
    p.add('ما الفرق بين التشبيه البليغ والاستعارة؟')
    p.add('هل ستكون الكناية في بكالوريا 2027؟')
    p.add('الدرس رائع والشرح واضح جدا')
    await syncOnce(db, p.client)
    const qs = (await tool('get_pending_questions')).data.questions
    expect(qs).toHaveLength(3)
    const r = await tool('submit_batch_answers', {
      answers: [{ questionId: qs[0].questionId, answer: GOOD, confidence: 'high', basis: 'ملخص الصورة البيانية' }],
      flags: [
        { questionId: qs[1].questionId, reason: 'NO_CONFIRMED_ANSWER', note: 'توقعات غير موجودة في المادة' },
        { questionId: qs[2].questionId, reason: 'NOT_A_QUESTION' }
      ]
    })
    expect(r.data).toMatchObject({ processed: 3, succeeded: 3 })
    const pub = p.calls.filter((c) => c.tool === 'publish_reply')
    expect(pub).toHaveLength(1)
    expect(pub[0]!.input).toMatchObject({ author: 'NOVA_TEACHER', approve: false })
    expect(p.comments[0]!.replyAuthor).toBe('NOVA_TEACHER')
    const s = (await tool('get_statistics')).data
    expect(s).toMatchObject({ answered: 1, needsTeacher: 1, ignored: 1, waiting: 0 })
    expect(s.lastSuccessfulRun).toMatchObject({ engine: 'claude_mcp', answered: 1, flagged: 1 })
  })

  it('إن ردّ الأستاذ قبل النشر: لا يُكتب فوق ردّه ويُغلق السؤال', async () => {
    await saveSettings(db, { autoPublish: true })
    const c = p.add('ما الفرق بين التشبيه البليغ والاستعارة؟')
    await syncOnce(db, p.client)
    const [q] = (await tool('get_pending_questions')).data.questions
    p.teacherReplies(c.commentId, 'ردّ الأستاذ')
    const r = await tool('submit_answer', { questionId: q.questionId, answer: GOOD, confidence: 'high', basis: 'ملخص' })
    expect(r.data.state).toBe('failed')
    expect(p.comments[0]!.reply).toBe('ردّ الأستاذ')
    expect((await statistics(db)).closed).toBe(1)
  })

  it('الإيقاف المؤقت يوقف التسليم والإجابة', async () => {
    p.add('كيف أعرب كأنّ؟')
    await syncOnce(db, p.client)
    await saveSettings(db, { paused: true })
    expect((await tool('get_pending_questions')).data.paused).toBe(true)
    const [{ id }] = (await db.query<{ id: string }>('SELECT id FROM questions')).rows as [{ id: string }]
    await expectCode(() => submitAnswer(db, p.client, { questionId: id, answer: GOOD, confidence: 'high', basis: 'x y z' }), 'PAUSED')
  })

  it('الحجز المنتهي يعيد السؤال إلى الطابور؛ والسؤال المحال لا يُجاب آليًا', async () => {
    p.add('كيف أعرب كأنّ؟')
    await syncOnce(db, p.client)
    const { questions } = await claimPending(db, 5)
    await db.query(`UPDATE questions SET claimed_at = now() - interval '31 minutes'`)
    expect((await claimPending(db, 5)).questions).toHaveLength(1)
    await flagQuestion(db, { questionId: questions[0]!.id, reason: 'NEEDS_TEACHER' })
    await expectCode(() => submitAnswer(db, p.client, { questionId: questions[0]!.id, answer: GOOD, confidence: 'high', basis: 'x y z' }), 'NOT_OPEN')
  })
})

describe('محرك Claude API (للمستقبل)', () => {
  it('يجيب أو يحيل بالقواعد نفسها، ويحيل عند خطأ النموذج', async () => {
    await saveSettings(db, { autoPublish: true })
    p.add('ما الفرق بين التشبيه البليغ والاستعارة؟')
    p.add('متى البكالوريا؟')
    await syncOnce(db, p.client)
    let n = 0
    const replies = [{ action: 'answer', answer: GOOD, confidence: 'high', basis: 'سياق الحصة' }, { action: 'flag', reason: 'NEEDS_TEACHER', note: 'ليس علميًا' }]
    const r = await runApiBatch(db, p.client, { apiKey: 'test', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: JSON.stringify(replies[n++]) }] }) }) })
    expect(r).toMatchObject({ fetched: 2, answered: 1, flagged: 1, errors: 0 })
    expect(p.comments[0]!.replyAuthor).toBe('NOVA_TEACHER')
  })
})
