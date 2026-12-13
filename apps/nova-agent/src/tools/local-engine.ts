/**
 * تشغيل/إيقاف النموذج المحلي (Qwen) في وضع المسودة — من الخادم:
 *   docker exec nova-agent-nova-agent-1 node dist/tools/local-engine.js on|off|status
 * «on» يفعّل ollama-qwen احتياطيًا لـClaude ويضبط الوضع على «draft» (لا إرسال إلا الموثَّق).
 */
import { createDb } from '../db/index.js'
import { DEFAULT_ENGINE_SETTINGS, engineSettingsSchema } from '../ai/settings.js'

async function main() {
  const cmd = process.argv[2] ?? 'status'
  const db = await createDb(process.env.DATABASE_URL ?? '')
  const cur = engineSettingsSchema.safeParse((await db.query<{ value: unknown }>(`SELECT value FROM settings WHERE key='ai.engines'`)).rows[0]?.value)
  const s = cur.success ? cur.data : DEFAULT_ENGINE_SETTINGS
  if (cmd === 'on' || cmd === 'off') {
    const next = { ...s, providers: s.providers.map((p) => (p.id === 'ollama-qwen' ? { ...p, enabled: cmd === 'on' } : p)), fallback: cmd === 'on' ? 'ollama-qwen' : s.fallback }
    engineSettingsSchema.parse(next)
    await db.query(`INSERT INTO settings (key, value) VALUES ('ai.engines', $1) ON CONFLICT (key) DO UPDATE SET value=$1`, [JSON.stringify(next)])
    await db.query(`INSERT INTO settings (key, value) VALUES ('ai.localMode', '"draft"') ON CONFLICT (key) DO UPDATE SET value='"draft"'`)
  }
  const after = engineSettingsSchema.safeParse((await db.query<{ value: unknown }>(`SELECT value FROM settings WHERE key='ai.engines'`)).rows[0]?.value)
  const q = (after.success ? after.data : DEFAULT_ENGINE_SETTINGS).providers.find((p) => p.id === 'ollama-qwen')
  const mode = (await db.query<{ value: unknown }>(`SELECT value FROM settings WHERE key='ai.localMode'`)).rows[0]?.value ?? 'draft'
  console.log(`Qwen: ${q?.enabled ? 'مفعّل' : 'مطفأ'} · النموذج ${q?.model} · الوضع: ${mode === 'auto' ? 'تلقائي' : 'مسودة'}`)
  await db.close()
}
main().catch((e) => {
  console.error('✗', (e as Error).message)
  process.exit(1)
})
