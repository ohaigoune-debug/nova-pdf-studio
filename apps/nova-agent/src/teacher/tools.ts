/**
 * أدوات MCP السبع لتبويب «أستاذ نوفا الذكي» داخل Nova Agent (منقولة من NOVA Teacher). كل أداة: مخطط مدخلات zod + منفّذ.
 * لا تصل أي أداة إلى اسم التلميذ أو هاتفه أو معرّفه: مرجع مستعار ومستوى وشعبة فقط.
 */
import { z } from 'zod'
import type { Db } from '../db/index.js'
import type { PlatformClient } from './client.js'
import { ANSWER_MAX, ANSWER_MIN, claimPending, FLAG_REASONS, flagQuestion, getQuestion, previousExchanges, questionOut, statistics, submitAnswer, TeacherError } from './questions.js'

export interface ToolDeps {
  db: Db
  platform: PlatformClient
  source: 'claude_mcp' | 'claude_api'
}

const answerSchema = z.object({
  questionId: z.string().uuid(),
  answer: z.string().min(ANSWER_MIN).max(ANSWER_MAX),
  confidence: z.enum(['high', 'medium']),
  basis: z.string().min(3).max(300)
})
const flagSchema = z.object({
  questionId: z.string().uuid(),
  reason: z.enum(FLAG_REASONS),
  note: z.string().max(500).optional()
})

export const ANSWER_RULES = [
  'أجب فقط من المادة العلمية المعتمدة في مشروعك (الكتب، الدروس، الملخصات، التصحيحات النموذجية، تعليمات الأستاذ) ومن teacherGuide إن وُجد.',
  'لا تخترع معلومة ولا مثالًا ولا شاهدًا ولا إعرابًا غير موجود أو غير مؤكد. إن لم تجد جوابًا مؤكدًا: teacher_flag_question بسبب NO_CONFIRMED_ANSWER أو OUT_OF_MATERIAL.',
  'إن لم يكن التعليق استفسارًا علميًا أو دراسيًا (شكر، دعاء، تحية، شكوى تقنية، طلب اشتراك…): teacher_flag_question بسبب NOT_A_QUESTION — لا ترد عليه.',
  'الأسئلة التقنية أو المالية أو عن الاشتراك والدفع والتوصيل ليست من عملك: NEEDS_TEACHER.',
  'الإجابة بالعربية الفصحى المبسطة، واضحة ودقيقة وقصيرة (عادة 3–8 أسطر)، مناسبة لمستوى التلميذ وشعبته، تبدأ بالجواب مباشرة دون مقدمات ولا تحية طويلة.',
  'لا توقيع في النص: المنصة تعرض الإجابة باسم «الأستاذ الذكي — NOVA Teacher» تلقائيًا.',
  'لا تكرر إجابة سبق نشرها للتلميذ نفسه (انظر previousExchanges)، ولا تجب عن سؤال واحد مرتين.',
  'confidence=high فقط إذا كان الجواب منصوصًا في المادة؛ medium إذا استُنتج منها مباشرة. أي شك أكبر ⇒ teacher_flag_question.',
  'basis: اذكر باختصار مصدر الجواب من مادتك (مثال: «ملخص الصورة البيانية — الحصة 3»).',
  'إن كان hasImage=true فالتلميذ أرفق صورة (ورقة تمرين، صفحة كتاب…): استدعِ teacher_get_question_context لتراها قبل الإجابة. إن كانت غير مقروءة أو لا علاقة لها بالدرس فأحِل السؤال.'
]

/** صورة ترافق نتيجة أداة: تُعاد لـClaude ككتلة image في MCP */
export interface ToolImage {
  data: string
  mimeType: string
}
export const IMAGES = Symbol('images')

export interface Tool {
  name: string
  title: string
  description: string
  input: z.ZodTypeAny
  readOnly: boolean
  run(deps: ToolDeps, input: any): Promise<unknown>
}

export const TOOLS: Tool[] = [
  {
    name: 'teacher_get_pending_questions',
    title: 'جلب الأسئلة غير المجاب عنها',
    description: 'يجلب دفعة من أسئلة التلاميذ المنتظرة (الأقدم أولًا) ويحجزها لك 30 دقيقة كي لا يُجاب عن سؤال مرتين. يعيد مع كل سؤال الحصة والمادة والمستوى والشعبة، وقواعد الإجابة، وتعليمات الأستاذ (teacherGuide). استدعِه مرة واحدة في بداية كل جولة.',
    input: z.object({ limit: z.number().int().min(1).max(30).optional() }),
    readOnly: false,
    async run({ db, source }, input: { limit?: number }) {
      const r = await claimPending(db, input.limit ?? 15, source)
      if (r.paused) return { paused: true, message: 'الأستاذ الذكي موقوف مؤقتًا من لوحة التحكم. لا تفعل شيئًا.', questions: [] }
      return {
        paused: false,
        runId: r.runId,
        count: r.questions.length,
        autoPublish: r.settings.autoPublish,
        rules: ANSWER_RULES,
        teacherGuide: r.settings.teachingGuide || null,
        questions: r.questions.map(questionOut),
        next: r.questions.length ? 'لكل سؤال: teacher_get_question_context عند الحاجة، ثم teacher_submit_batch_answers مرة واحدة بالأجوبة والإحالات معًا.' : 'لا أسئلة تنتظر. انتهِ.'
      }
    }
  },
  {
    name: 'teacher_get_question_context',
    title: 'سياق السؤال والدرس',
    description: 'يعيد السؤال مع سياق الحصة من المنصة (الملخص، بداية المحتوى، الوحدة، آخر التعليقات المنشورة مع ردودها) وما سبق أن سأله التلميذ نفسه في هذه الحصة مع الأجوبة، والصورة التي أرفقها التلميذ إن وُجدت.',
    input: z.object({ questionId: z.string().uuid() }),
    readOnly: true,
    async run({ db, platform }, input: { questionId: string }) {
      const q = await getQuestion(db, input.questionId)
      const lesson = await platform.lessonContext(q.content_id).catch(() => null)
      const img = q.has_image ? await platform.commentImage(q.comment_id).catch(() => null) : null
      const out: Record<string | symbol, unknown> = { ...questionOut(q), lessonContext: lesson, previousExchanges: await previousExchanges(db, q), image: q.has_image ? (img ? 'مرفقة أدناه' : 'تعذّر جلبها — أحِل السؤال إن كان الجواب يعتمد عليها') : null }
      if (img) out[IMAGES] = [{ data: img.base64, mimeType: img.mimeType }] satisfies ToolImage[]
      return out
    }
  },
  {
    name: 'teacher_get_student_context',
    title: 'المعلومات الدراسية للتلميذ',
    description: 'المعلومات الدراسية الضرورية فقط عن صاحب السؤال: المستوى والشعبة وعدد أسئلته في هذه الحصة. لا اسم ولا هاتف ولا أي معطى شخصي.',
    input: z.object({ questionId: z.string().uuid() }),
    readOnly: true,
    async run({ db, platform }, input: { questionId: string }) {
      const q = await getQuestion(db, input.questionId)
      const live = await platform.studentContext(q.comment_id).catch(() => null)
      return { questionId: q.id, studentRef: q.student_ref, level: live?.level ?? q.student_level, stream: live?.stream ?? q.student_stream, questionsInThisLesson: live?.questionsInThisLesson ?? null }
    }
  },
  {
    name: 'teacher_submit_answer',
    title: 'إرسال إجابة علمية',
    description: 'يرسل إجابة عن سؤال واحد. تُنشر فورًا تحت تعليق التلميذ إن كان النشر التلقائي مفعّلًا، وإلا تبقى مسودة يعتمدها الأستاذ. يرفض الإجابة الثانية عن السؤال نفسه، والإجابة التي تحمل عدم يقين.',
    input: answerSchema,
    readOnly: false,
    run: ({ db, platform, source }, input: z.infer<typeof answerSchema>) => submitAnswer(db, platform, input, source)
  },
  {
    name: 'teacher_submit_batch_answers',
    title: 'إرسال مجموعة إجابات وإحالات دفعة واحدة',
    description: 'الطريقة المفضلة في نهاية الجولة: answers (حتى 30 إجابة) وflags (إحالات أو «ليس سؤالًا») في نداء واحد. كل عنصر يُعالج وحده: فشل عنصر لا يوقف البقية.',
    input: z.object({ answers: z.array(answerSchema).max(30).optional(), flags: z.array(flagSchema).max(30).optional() }),
    readOnly: false,
    async run({ db, platform, source }, input: { answers?: z.infer<typeof answerSchema>[]; flags?: z.infer<typeof flagSchema>[] }) {
      const results: unknown[] = []
      for (const a of input.answers ?? []) {
        try {
          results.push({ ok: true, ...(await submitAnswer(db, platform, a, source)) })
        } catch (e) {
          results.push({ ok: false, questionId: a.questionId, error: (e as TeacherError).code ?? 'ERROR', message: (e as Error).message })
        }
      }
      for (const f of input.flags ?? []) {
        try {
          results.push({ ok: true, flagged: true, ...(await flagQuestion(db, f)) })
        } catch (e) {
          results.push({ ok: false, questionId: f.questionId, error: (e as TeacherError).code ?? 'ERROR', message: (e as Error).message })
        }
      }
      return { processed: results.length, succeeded: results.filter((r) => (r as { ok: boolean }).ok).length, results }
    }
  },
  {
    name: 'teacher_flag_question',
    title: 'إحالة السؤال إلى الأستاذ',
    description: 'يحيل السؤال إلى الأستاذ للمراجعة حين لا يوجد جواب مؤكد في المادة المعتمدة، أو يحتاج رأيه. reason=NOT_A_QUESTION للتعليقات التي ليست استفسارًا علميًا (تُتجاهل دون رد)، وDUPLICATE للمكرر.',
    input: flagSchema,
    readOnly: false,
    run: ({ db }, input: z.infer<typeof flagSchema>) => flagQuestion(db, input)
  },
  {
    name: 'teacher_get_statistics',
    title: 'إحصائيات المعالجة',
    description: 'أعداد الأسئلة حسب الحالة، أسئلة اليوم وإجاباته، متوسط زمن الإجابة، آخر معالجة ناجحة وآخر مزامنة مع المنصة.',
    input: z.object({}),
    readOnly: true,
    run: ({ db }) => statistics(db)
  }
]
