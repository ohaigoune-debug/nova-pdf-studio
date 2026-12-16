/**
 * إعدادات NOVA Teacher — تُدار من لوحة التحكم، وتُخزَّن في جدول settings.
 * القيم الافتراضية محافظة: لا نشر تلقائي ولا نشر للتعليق للجميع حتى يقرّر المالك.
 */
import type { Db } from '../db/index.js'

export type Engine = 'claude_mcp' | 'claude_api'

export interface Settings {
  /** النشر التلقائي: الإجابة تُنشر فور وصولها. إن أُطفئ تبقى مسودة حتى يعتمدها المالك */
  autoPublish: boolean
  /** نشر التعليق نفسه للجميع مع الإجابة (وإلا يراه صاحبه وحده حتى يوافق الأستاذ كالمعتاد) */
  approveOnAnswer: boolean
  /** all = كل المواد والدورات؛ selected = ما في القائمتين فقط */
  scopeMode: 'all' | 'selected'
  allowedSubjects: string[]
  allowedCourses: string[]
  /** آلية التشغيل: Claude عبر MCP (الافتراضي) أو Claude API (لاحقًا) */
  engine: Engine
  /** تعليمات المالك العلمية والبيداغوجية المختصرة — تُرسل مع كل دفعة أسئلة */
  teachingGuide: string
  /** إيقاف مؤقت لكل شيء (لا جلب للأسئلة ولا قبول للإجابات) */
  paused: boolean
  /** دورة جلب التعليقات من المنصة (دقائق) */
  syncMinutes: number
  /** أقصى عدد أسئلة يُسلَّم لـClaude في الدفعة الواحدة */
  batchSize: number
}

export const DEFAULT_SETTINGS: Settings = {
  autoPublish: false,
  approveOnAnswer: false,
  scopeMode: 'all',
  allowedSubjects: [],
  allowedCourses: [],
  engine: 'claude_mcp',
  teachingGuide: '',
  paused: false,
  syncMinutes: 5,
  batchSize: 15
}

export async function loadSettings(db: Db): Promise<Settings> {
  const rows = (await db.query<{ key: string; value: unknown }>('SELECT key, value FROM teacher_settings')).rows
  const s: Record<string, unknown> = { ...DEFAULT_SETTINGS }
  for (const r of rows) if (r.key in DEFAULT_SETTINGS) s[r.key] = r.value
  return s as unknown as Settings
}

export async function saveSettings(db: Db, patch: Partial<Settings>): Promise<Settings> {
  const cur = await loadSettings(db)
  const next: Settings = { ...cur }
  if (typeof patch.autoPublish === 'boolean') next.autoPublish = patch.autoPublish
  if (typeof patch.approveOnAnswer === 'boolean') next.approveOnAnswer = patch.approveOnAnswer
  if (patch.scopeMode === 'all' || patch.scopeMode === 'selected') next.scopeMode = patch.scopeMode
  if (Array.isArray(patch.allowedSubjects)) next.allowedSubjects = patch.allowedSubjects.map(String).filter((x) => /^[\w-]{1,40}$/.test(x)).slice(0, 50)
  if (Array.isArray(patch.allowedCourses)) next.allowedCourses = patch.allowedCourses.map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 200)
  if (patch.engine === 'claude_mcp' || patch.engine === 'claude_api') next.engine = patch.engine
  if (typeof patch.teachingGuide === 'string') next.teachingGuide = patch.teachingGuide.slice(0, 12_000)
  if (typeof patch.paused === 'boolean') next.paused = patch.paused
  if (Number.isFinite(patch.syncMinutes)) next.syncMinutes = Math.min(60, Math.max(1, Math.floor(Number(patch.syncMinutes))))
  if (Number.isFinite(patch.batchSize)) next.batchSize = Math.min(30, Math.max(1, Math.floor(Number(patch.batchSize))))
  for (const [k, v] of Object.entries(next)) {
    if (JSON.stringify(v) !== JSON.stringify((cur as unknown as Record<string, unknown>)[k])) await db.query(`INSERT INTO teacher_settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2, updated_at=now()`, [k, JSON.stringify(v)])
  }
  return next
}

/** هل يُسمح للأستاذ الذكي بالرد في هذه المادة/الدورة؟ */
export function inScope(s: Settings, q: { subjectCode: string | null; courseId: string | null }): boolean {
  if (s.scopeMode === 'all') return true
  return (q.subjectCode !== null && s.allowedSubjects.includes(q.subjectCode)) || (q.courseId !== null && s.allowedCourses.includes(q.courseId))
}
