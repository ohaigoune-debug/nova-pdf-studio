/**
 * نقطة الإقلاع: npm start (بعد npm run build) أو داخل حاوية Docker.
 * الإعدادات من البيئة فقط (انظر .env.example). لا أسرار في الشيفرة.
 */
import { createDb } from './db/index.js'
import { createHttpServer } from './http.js'
import { dbCallLogger, makeBackend } from './mcp/backend.js'
import { createMcp } from './mcp/server.js'
import { platformClient } from './platform/client.js'
import { MemoryLedger } from './ai/engine.js'
import { runOnce } from './worker.js'

const env = (k: string, d = '') => process.env[k] ?? d

async function main() {
  const db = await createDb(env('DATABASE_URL', 'pglite://./data/nova-agent'))
  const platform = platformClient({ baseUrl: env('PLATFORM_BASE_URL', 'https://madrasadz.com'), serviceKey: env('PLATFORM_SERVICE_KEY') })
  const backend = makeBackend(db, platform)
  const logger = dbCallLogger(db)
  const mcp = createMcp(db, backend, logger, { publicUrl: env('PUBLIC_URL', 'https://agent.madrasadz.com').replace(/\/+$/, ''), ownerPassword: env('MCP_OWNER_PASSWORD') })
  const server = createHttpServer({ db, mcp, meta: { appId: env('META_APP_ID'), appSecret: env('META_APP_SECRET'), verifyToken: env('META_VERIFY_TOKEN') } })
  // العامل: يلتقط المهام كل ثانية (نسخة واحدة؛ SKIP LOCKED يسمح بأكثر لاحقًا)
  const KEYS: Record<string, string> = { 'claude-api': env('ANTHROPIC_API_KEY'), openai: env('OPENAI_API_KEY'), gemini: env('GEMINI_API_KEY'), deepseek: env('DEEPSEEK_API_KEY') }
  const workerDeps = { db, platform, engine: { ledger: new MemoryLedger(), backend, logger, keyFor: (id: string) => KEYS[id] || undefined, breakers: new Map() } }
  let busy = false
  const tick = setInterval(async () => {
    if (busy) return
    busy = true
    try {
      while (await runOnce(workerDeps)) {}
    } catch (e) {
      console.error('[worker]', (e as Error).message)
    } finally {
      busy = false
    }
  }, 1000)
  const port = Number(env('PORT', '8790'))
  server.listen(port, () => console.log(`nova-agent listening on :${port} (${db.kind})`))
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
