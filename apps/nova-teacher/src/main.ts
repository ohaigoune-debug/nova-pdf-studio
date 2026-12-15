/**
 * نقطة الإقلاع: npm start (بعد npm run build) أو داخل حاوية Docker.
 * الإعدادات من البيئة فقط (انظر .env.example). لا أسرار في الشيفرة.
 */
import { createAdminApi, platformHealth } from './admin/api.js'
import { ADMIN_PAGE } from './admin/web.js'
import { loadSettings } from './core/settings.js'
import { syncOnce } from './core/sync.js'
import { createDb } from './db/index.js'
import { runApiBatch } from './engines/claude-api.js'
import { createHttpServer } from './http.js'
import { createMcp } from './mcp/server.js'
import { platformClient } from './platform/client.js'

const env = (k: string, d = '') => process.env[k] ?? d

async function main() {
  const db = await createDb(env('DATABASE_URL', 'pglite://./data/nova-teacher'))
  const platform = platformClient({ baseUrl: env('PLATFORM_BASE_URL', 'https://madrasadz.com'), serviceKey: env('PLATFORM_SERVICE_KEY') })
  const ownerPassword = env('ADMIN_PASSWORD') || env('MCP_OWNER_PASSWORD')
  const apiKey = env('ANTHROPIC_API_KEY')

  let syncing: Promise<unknown> | null = null
  const syncNow = () => (syncing ??= syncOnce(db, platform).finally(() => (syncing = null)))

  const mcp = createMcp(db, platform, { publicUrl: env('PUBLIC_URL', 'https://teacher.madrasadz.com').replace(/\/+$/, ''), ownerPassword: env('MCP_OWNER_PASSWORD') || ownerPassword })
  const admin = createAdminApi({ db, platform, ownerPassword, syncNow, apiKeyPresent: Boolean(apiKey) })
  const server = createHttpServer({ db, mcp, admin, adminPage: ADMIN_PAGE, platformHealth: () => platformHealth(platform) })

  // دورة الخلفية كل دقيقة: مزامنة حسب syncMinutes، وتشغيل محرك API إن اختاره المالك
  let lastSync = 0
  let busy = false
  const tick = setInterval(async () => {
    if (busy) return
    busy = true
    try {
      const s = await loadSettings(db)
      if (!s.paused && Date.now() - lastSync >= s.syncMinutes * 60_000) {
        lastSync = Date.now()
        await syncNow().catch((e) => console.error('[sync]', (e as Error).message))
      }
      if (!s.paused && s.engine === 'claude_api' && apiKey) await runApiBatch(db, platform, { apiKey, model: env('ANTHROPIC_MODEL') || undefined })
    } catch (e) {
      console.error('[tick]', (e as Error).message)
    } finally {
      busy = false
    }
  }, 60_000)

  const port = Number(env('PORT', '8791'))
  server.listen(port, () => console.log(`nova-teacher listening on :${port} (${db.kind})`))
  setTimeout(() => void syncNow().catch(() => {}), 3000)
  const stop = async () => {
    clearInterval(tick)
    server.close()
    await db.close()
    process.exit(0)
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
