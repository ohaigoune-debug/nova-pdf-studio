/**
 * إشعارات آبل (APNs) بمفتاح .p8 — بلا مكتبات (نفس طريقة Nova Social).
 * تُرسل عند: طلب موافقة جديد، أو محادثة تحتاج تدخلًا. بلا أي معطى شخصي في نص الإشعار.
 * المفتاح نفسه لفريق Apple يصلح لكل التطبيقات (APNS_KEY_ID / APNS_TEAM_ID / APNS_KEY_P8_BASE64).
 */
import crypto from 'node:crypto'
import http2 from 'node:http2'
import type { Db } from '../db/index.js'

export interface ApnsConfig {
  keyId: string
  teamId: string
  keyP8: string
  bundleId: string
}

let cfg: ApnsConfig | null = null
let db: Db | null = null
let cachedJwt: string | null = null
let cachedAt = 0
const lastSent = new Map<string, number>()

export function configureApns(database: Db, c: Partial<ApnsConfig>) {
  db = database
  cfg = c.keyId && c.teamId && c.keyP8 ? { keyId: c.keyId, teamId: c.teamId, keyP8: c.keyP8, bundleId: c.bundleId || 'com.haigoune.novaagent' } : null
}

export const apnsEnabled = () => cfg !== null

function jwt(): string {
  if (cachedJwt && Date.now() - cachedAt < 40 * 60_000) return cachedJwt
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: cfg!.keyId })).toString('base64url')
  const claims = Buffer.from(JSON.stringify({ iss: cfg!.teamId, iat: Math.floor(Date.now() / 1000) })).toString('base64url')
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${claims}`), { key: cfg!.keyP8, dsaEncoding: 'ieee-p1363' }).toString('base64url')
  cachedJwt = `${header}.${claims}.${sig}`
  cachedAt = Date.now()
  return cachedJwt
}

function sendOne(token: string, env: string, payload: unknown): Promise<{ ok: boolean; reason?: string }> {
  const host = env === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com'
  return new Promise((resolve) => {
    let client: http2.ClientHttp2Session
    try {
      client = http2.connect(host)
    } catch (e) {
      return resolve({ ok: false, reason: (e as Error).message })
    }
    client.on('error', (e) => resolve({ ok: false, reason: e.message }))
    const req = client.request({ ':method': 'POST', ':path': `/3/device/${token}`, authorization: `bearer ${jwt()}`, 'apns-topic': cfg!.bundleId, 'apns-push-type': 'alert', 'apns-priority': '10', 'content-type': 'application/json' })
    let status = 0
    let data = ''
    req.on('response', (h) => (status = Number(h[':status'])))
    req.on('data', (c) => (data += c))
    req.on('end', () => {
      client.close()
      let reason = ''
      try {
        reason = JSON.parse(data).reason
      } catch {}
      resolve({ ok: status === 200, reason })
    })
    req.on('error', (e) => {
      client.close()
      resolve({ ok: false, reason: e.message })
    })
    req.setTimeout(15_000, () => {
      req.close()
      client.close()
      resolve({ ok: false, reason: 'timeout' })
    })
    req.end(JSON.stringify(payload))
  })
}

/** إشعار للمدير — يُتجاهل بصمت إن لم تُضبط مفاتيح APNs. dedupeKey يمنع تكرار الإشعار نفسه خلال 10 دقائق. */
export async function notifyAdmin(n: { title: string; body: string; kind: 'approval' | 'human'; dedupeKey?: string }): Promise<void> {
  if (!cfg || !db) return
  const key = n.dedupeKey ?? `${n.kind}:${n.body}`
  if (Date.now() - (lastSent.get(key) ?? 0) < 10 * 60_000) return
  lastSent.set(key, Date.now())
  if (lastSent.size > 5000) lastSent.clear()
  const devices = (await db.query<{ apns_token: string; env: string }>(`SELECT apns_token, env FROM devices`)).rows
  const payload = { aps: { alert: { title: n.title, body: n.body }, sound: 'default', 'thread-id': n.kind }, kind: n.kind }
  for (const d of devices) {
    const r = await sendOne(d.apns_token, d.env, payload)
    if (!r.ok && ['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic'].includes(r.reason ?? '')) await db.query(`DELETE FROM devices WHERE apns_token=$1`, [d.apns_token])
  }
}
