/**
 * ضبط بوت تليغرام مرة واحدة (بعد وضع TELEGRAM_BOT_TOKEN وTELEGRAM_WEBHOOK_SECRET في .env):
 *   docker exec nova-agent-nova-agent-1 node dist/tools/telegram-setup.js
 * يسجّل الويب هوك agent.madrasadz.com/webhooks/telegram بالسرّ، والأوامر، ووصف البوت،
 * ثم يطبع اسم البوت لوضعه في المنصة (TELEGRAM_BOT_USERNAME). لا يطبع الرمز ولا السرّ.
 */
import { tgCall, TG_COMMANDS } from '../telegram/bot.js'

async function main() {
  const token = process.env.TELEGRAM_BOT_TOKEN ?? ''
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET ?? ''
  const base = (process.env.PUBLIC_URL ?? 'https://agent.madrasadz.com').replace(/\/+$/, '')
  if (!/^\d+:[\w-]{30,}$/.test(token)) throw new Error('TELEGRAM_BOT_TOKEN غير مضبوط أو غير صالح')
  if (!/^[\w-]{16,256}$/.test(secret)) throw new Error('TELEGRAM_WEBHOOK_SECRET غير مضبوط (16 حرفًا على الأقل: أحرف وأرقام و_ و-)')
  const d = { token }
  const me = await tgCall(d, 'getMe', {})
  if (!me.ok) throw new Error(`getMe: ${me.description}`)
  const username = (me.result as { username: string }).username
  const steps: [string, Record<string, unknown>][] = [
    ['setWebhook', { url: `${base}/webhooks/telegram`, secret_token: secret, allowed_updates: ['message', 'my_chat_member'], drop_pending_updates: true, max_connections: 20 }],
    ['setMyCommands', { commands: TG_COMMANDS }],
    ['setMyShortDescription', { short_description: 'تنبيهات منصة مدرسة: مواعيد الحصص المباشرة والإعلانات المهمة 🔔' }],
    ['setMyDescription', { description: 'البوت الرسمي لمنصة مدرسة (madrasadz.com) — الأستاذ حيقون أسامة.\nاربط حسابك لتصلك مواعيد الحصص المباشرة والتنبيهات المهمة. اضغط «ابدأ / Start».' }]
  ]
  for (const [method, body] of steps) {
    const r = await tgCall(d, method, body)
    console.log(`${r.ok ? '✓' : '✗'} ${method}${r.ok ? '' : `: ${r.description}`}`)
    if (!r.ok) process.exitCode = 1
  }
  const info = await tgCall(d, 'getWebhookInfo', {})
  const w = info.result as { url?: string; pending_update_count?: number; last_error_message?: string } | undefined
  console.log(`الويب هوك: ${w?.url ?? '—'}${w?.last_error_message ? ` (آخر خطأ: ${w.last_error_message})` : ''}`)
  console.log(`اسم البوت: @${username}`)
  console.log(`ضع في .env المنصة: TELEGRAM_BOT_USERNAME=${username}`)
}

main().catch((e) => {
  console.error('✗', (e as Error).message)
  process.exit(1)
})
