/**
 * محرك Claude API — للمستقبل (المرحلة الأولى تعمل بـClaude عبر MCP).
 * لا يعمل إلا إذا: اختار المالك «Claude API» في الإعدادات، ووُجد ANTHROPIC_API_KEY في البيئة.
 * يستعمل الأدوات نفسها (الحجز، الإجابة، الإحالة)، فقواعد منع التكرار والنشر والإحالة واحدة في الآليتين.
 * تنبيه: Claude API لا يرى ملفات مشروع Claude؛ يعتمد على teacherGuide وسياق الحصة فقط — لذلك يُحيل أكثر.
 */
import type { Db } from '../db/index.js'
import type { PlatformClient } from '../platform/client.js'
import { claimPending, flagQuestion, previousExchanges, questionOut, submitAnswer, type FlagReason } from '../core/questions.js'
import { ANSWER_RULES } from '../mcp/tools.js'

export type ApiFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>

export interface ApiEngineOpts {
  apiKey: string
  model?: string
  fetchImpl?: ApiFetch
}

const SYSTEM = (guide: string) =>
  [
    'أنت «الأستاذ الذكي — NOVA Teacher» لمنصة مدرسة. تجيب عن سؤال تلميذ واحد تحت حصة.',
    ...ANSWER_RULES,
    guide ? `تعليمات الأستاذ ومادته المعتمدة:\n${guide}` : 'لا توجد مادة معتمدة مرفقة: لا تجب إلا إذا كان الجواب منصوصًا في سياق الحصة المرفق، وإلا أحِل السؤال.',
    'أعد JSON فقط بهذا الشكل: {"action":"answer","answer":"...","confidence":"high|medium","basis":"..."} أو {"action":"flag","reason":"NO_CONFIRMED_ANSWER|OUT_OF_MATERIAL|NEEDS_TEACHER|NOT_A_QUESTION|INAPPROPRIATE|DUPLICATE","note":"..."}'
  ].join('\n')

export async function runApiBatch(db: Db, platform: PlatformClient, opts: ApiEngineOpts) {
  const f = opts.fetchImpl ?? (fetch as unknown as ApiFetch)
  const batch = await claimPending(db, 10, 'claude_api')
  const out = { answered: 0, flagged: 0, errors: 0 }
  for (const q of batch.questions) {
    try {
      const lesson = await platform.lessonContext(q.content_id).catch(() => null)
      const prompt = JSON.stringify({ ...questionOut(q), lessonContext: lesson, previousExchanges: await previousExchanges(db, q) })
      const img = q.has_image ? await platform.commentImage(q.comment_id).catch(() => null) : null
      const content = img ? [{ type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.base64 } }, { type: 'text', text: prompt }] : prompt
      const res = await f('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': opts.apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: opts.model ?? 'claude-sonnet-5-5', max_tokens: 1200, system: SYSTEM(batch.settings.teachingGuide), messages: [{ role: 'user', content }] })
      })
      if (!res.ok) throw new Error(`API ${res.status}`)
      const j = await res.json()
      const text = String(j?.content?.find?.((c: any) => c.type === 'text')?.text ?? '')
      const m = /\{[\s\S]*\}/.exec(text)
      const d = m ? JSON.parse(m[0]) : null
      if (d?.action === 'answer') {
        await submitAnswer(db, platform, { questionId: q.id, answer: String(d.answer ?? ''), confidence: d.confidence === 'high' ? 'high' : 'medium', basis: String(d.basis ?? '') }, 'claude_api')
        out.answered++
      } else {
        await flagQuestion(db, { questionId: q.id, reason: (d?.reason as FlagReason) ?? 'NO_CONFIRMED_ANSWER', note: String(d?.note ?? 'تعذّر فهم ردّ النموذج') })
        out.flagged++
      }
    } catch (e) {
      out.errors++
      // خطأ في الإجابة (عدم يقين، رفض…) ⇒ إحالة آمنة بدل ترك السؤال محجوزًا
      await flagQuestion(db, { questionId: q.id, reason: 'NO_CONFIRMED_ANSWER', note: `محرك API: ${(e as Error).message}`.slice(0, 300) }).catch(() => {})
    }
  }
  return { ...out, fetched: batch.questions.length }
}
