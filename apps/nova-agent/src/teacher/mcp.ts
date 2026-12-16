/**
 * جسر أدوات «أستاذ نوفا الذكي» إلى موصل Nova Agent: نفس الأدوات السبع التي كانت في NOVA Teacher المستقل
 * (بأسماء teacher_*)، بضماناتها كما هي (لا تكرار، لا جواب بلا مصدر، لا جواب فيه شك). منفصلة عن سجل أدوات
 * خدمة الزبائن (policy/catalog) لأنها لا تمس بيانات التلميذ الشخصية ولا المحادثات.
 */
import type { Db } from '../db/index.js'
import type { PlatformClient } from './client.js'
import type { TeacherError } from './questions.js'
import { IMAGES, TOOLS, type ToolImage } from './tools.js'

export interface TeacherDeps {
  db: Db
  platform: PlatformClient
}

export const TEACHER_TOOLS = TOOLS

export async function runTeacherTool(deps: TeacherDeps | null, name: string, args: unknown) {
  const err = (code: string, message: string) => ({ isError: true, content: [{ type: 'text', text: JSON.stringify({ error: code, message }) }] })
  const tool = TOOLS.find((t) => t.name === name)
  if (!tool) return err('UNKNOWN_TOOL', 'أداة غير معروفة')
  if (!deps) return err('TEACHER_DISABLED', 'أستاذ نوفا الذكي غير مفعّل على الخادم (مفتاح بوابة الأستاذ TEACHER_SERVICE_KEY غير مضبوط). لا تفعل شيئًا.')
  const parsed = tool.input.safeParse(args ?? {})
  if (!parsed.success) return err('INVALID_INPUT', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('؛ ').slice(0, 500))
  try {
    const out = (await tool.run({ db: deps.db, platform: deps.platform, source: 'claude_mcp' }, parsed.data)) as Record<string | symbol, unknown>
    const images = (out?.[IMAGES] as ToolImage[] | undefined) ?? []
    const json = JSON.stringify(out)
    return { content: [{ type: 'text', text: json }, ...images.map((im) => ({ type: 'image', data: im.data, mimeType: im.mimeType }))], structuredContent: JSON.parse(json) }
  } catch (e) {
    const code = (e as TeacherError).code ?? 'ERROR'
    return err(code, code === 'ERROR' ? 'تعذّر تنفيذ الأداة الآن' : (e as Error).message)
  }
}
