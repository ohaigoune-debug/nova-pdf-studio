/**
 * خادم HTTP لـNOVA Teacher (node:http بلا إطار):
 *   GET  /health                       حالة الخدمة والقاعدة والمنصة
 *   GET  /admin                        لوحة التحكم
 *   *    /admin/api/*                  واجهة اللوحة
 *   *    /mcp /oauth/* /.well-known/*  موصل Claude
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Db } from './db/index.js'

type Route = (req: IncomingMessage, res: ServerResponse, url: URL, body: string) => Promise<boolean>

export interface HttpDeps {
  db: Db
  mcp: Route
  admin: Route
  adminPage: string
  platformHealth?: () => Promise<{ ok: boolean; message: string }>
}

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

function readBody(req: IncomingMessage, max: number): Promise<string> {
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
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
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
        const pending = await deps.db.query<{ n: number }>(`SELECT count(*)::int n FROM questions WHERE status IN ('pending','in_progress')`).then((r) => r.rows[0]!.n).catch(() => null)
        const platform = deps.platformHealth ? await deps.platformHealth().catch(() => ({ ok: false, message: 'error' })) : undefined
        return json(pending === null ? 503 : 200, { ok: pending !== null, db: pending !== null, waiting: pending, platform: platform ? { ok: platform.ok } : undefined })
      }
      if (url.pathname === '/' && req.method === 'GET') {
        res.writeHead(302, { location: '/admin' })
        return res.end()
      }
      if ((url.pathname === '/admin' || url.pathname === '/admin/') && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; img-src 'self' data:" })
        return res.end(deps.adminPage)
      }
      const raw = ['POST', 'PUT', 'DELETE'].includes(req.method ?? '') ? await readBody(req, 512_000) : ''
      if (await deps.admin(req, res, url, raw)) return
      if (await deps.mcp(req, res, url, raw)) return
      json(404, { error: 'not_found' })
    } catch (e) {
      const status = (e as { status?: number }).status ?? 500
      if (status >= 500) console.error('[http]', (e as Error).message)
      if (!res.headersSent) json(status, { error: status === 413 ? 'too_large' : 'internal' })
    }
  })
}
