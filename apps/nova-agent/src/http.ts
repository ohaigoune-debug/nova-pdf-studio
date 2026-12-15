/**
 * خادم HTTP لـNova Agent (node:http بلا إطار):
 *   GET  /health                 حالة الخدمة والقاعدة والطابور
 *   GET  /webhooks/meta          مصافحة الاشتراك
 *   POST /webhooks/meta          أحداث Meta (توقيع HMAC على الجسم الخام) ⇒ حفظ مرة واحدة + طابور
 *   POST /webhooks/telegram      تحديثات بوت تليغرام (ربط الحساب) بسرّ في الترويسة
 *   *    /mcp /oauth/* /.well-known/*   موصل Claude
 */
import { outboxStatus } from './meta/sender.js'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { Db } from './db/index.js'
import { ingestEvents } from './ingest.js'
import { parseWebhook, verifyMetaSignature, verifySubscription } from './meta/webhook.js'
import { checkSecret } from './telegram/bot.js'

export interface HttpDeps {
  db: Db
  mcp: (req: IncomingMessage, res: import('node:http').ServerResponse, url: URL, body: string) => Promise<boolean>
  admin?: (req: IncomingMessage, res: import('node:http').ServerResponse, url: URL, body: string) => Promise<boolean>
  adminPage?: string
  platformHealth?: () => Promise<{ ok: boolean; message: string }>
  meta: { appId: string; appSecret: string; verifyToken: string }
  /** بوت تليغرام: السر في ترويسة X-Telegram-Bot-Api-Secret-Token، والمعالجة لا تؤخر الرد */
  telegram?: { secret: string; onUpdate: (u: unknown) => Promise<unknown> }
  maxBodyBytes?: number
}

/** حد بسيط لكل IP (دقيقة) على المسارات العامة */
function rateLimiter(perMinute: number) {
  const hits = new Map<string, number[]>()
  return (ip: string) => {
    const t = Date.now()
    const arr = (hits.get(ip) ?? []).filter((x) => t - x < 60_000)
    arr.push(t)
    hits.set(ip, arr)
    if (hits.size > 10_000) hits.clear()
    return arr.length <= perMinute
  }
}

function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > max) {
        reject(Object.assign(new Error('too large'), { status: 413 }))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

export function createHttpServer(deps: HttpDeps): Server {
  const limit = rateLimiter(300)
  return createServer(async (req, res) => {
    const json = (status: number, data: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
      res.end(JSON.stringify(data))
    }
    try {
      const url = new URL(req.url ?? '/', 'http://local')
      const ip = String(req.headers['cf-connecting-ip'] ?? req.socket.remoteAddress ?? '')
      if (url.pathname !== '/health' && !limit(ip)) return json(429, { error: 'rate_limited' })

      if (url.pathname === '/health') {
        const db = await deps.db.query<{ n: number }>(`SELECT count(*)::int n FROM jobs WHERE status='queued'`).then((r) => r.rows[0]!.n).catch(() => null)
        const platform = deps.platformHealth ? await deps.platformHealth().catch(() => ({ ok: false, message: 'error' })) : undefined
        // لا يكشف أي سرّ: حالة القاعدة والطابور، وحالة الاتصال بالمنصة برمز الخطأ فقط
        const pages = await deps.db.query<{ n: number }>(`SELECT count(*)::int n FROM page_tokens`).then((r) => r.rows[0]!.n).catch(() => null)
        const outbox = await outboxStatus(deps.db).catch(() => null)
        return json(db === null ? 503 : 200, { ok: db !== null, db: db !== null, queued: db, pages, outbox: outbox ? { pending: outbox.pending ?? 0, sent: outbox.sent ?? 0, failed: outbox.failed ?? 0 } : null, platform: platform ? { ok: platform.ok, detail: platform.ok ? 'ok' : (/\(([A-Z_]+[^)]*)\)/.exec(platform.message)?.[1] ?? 'error') } : undefined })
      }

      if (url.pathname === '/webhooks/meta') {
        if (req.method === 'GET') {
          const challenge = verifySubscription(Object.fromEntries(url.searchParams), deps.meta.verifyToken)
          if (!challenge) return json(403, { error: 'forbidden' })
          res.writeHead(200, { 'content-type': 'text/plain' })
          return res.end(challenge)
        }
        if (req.method === 'POST') {
          const raw = await readBody(req, deps.maxBodyBytes ?? 1_000_000)
          if (!verifyMetaSignature(raw, req.headers['x-hub-signature-256'] as string | undefined, deps.meta.appSecret)) return json(401, { error: 'bad_signature' })
          let body: unknown
          try {
            body = JSON.parse(raw.toString('utf8'))
          } catch {
            return json(400, { error: 'bad_json' })
          }
          const r = await ingestEvents(deps.db, parseWebhook(body, deps.meta.appId))
          return json(200, { ok: true, ...r })
        }
      }

      if (url.pathname === '/webhooks/telegram' && req.method === 'POST') {
        if (!deps.telegram || !checkSecret(req.headers['x-telegram-bot-api-secret-token'] as string | undefined, deps.telegram.secret)) return json(401, { error: 'forbidden' })
        const raw = await readBody(req, 256_000)
        let upd: unknown
        try {
          upd = JSON.parse(raw.toString('utf8'))
        } catch {
          return json(400, { error: 'bad_json' })
        }
        await deps.telegram.onUpdate(upd).catch((e) => console.error('[telegram]', (e as Error).message))
        return json(200, { ok: true })
      }

      if ((url.pathname === '/admin' || url.pathname === '/admin/') && req.method === 'GET' && deps.adminPage) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'self'; script-src 'unsafe-inline' https://cdn.jsdelivr.net; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; img-src 'self' data:" })
        return res.end(deps.adminPage)
      }
      const maxBody = url.pathname === '/admin/api/kb/upload' ? 21_000_000 : 512_000
      const raw = ['POST', 'PUT', 'DELETE'].includes(req.method ?? '') ? (await readBody(req, maxBody)).toString('utf8') : ''
      if (deps.admin && (await deps.admin(req, res, url, raw))) return
      if (await deps.mcp(req, res, url, raw)) return
      json(404, { error: 'not_found' })
    } catch (e) {
      const status = (e as { status?: number }).status ?? 500
      if (status >= 500) console.error('[http]', (e as Error).message)
      if (!res.headersSent) json(status, { error: status === 413 ? 'too_large' : 'internal' })
    }
  })
}
