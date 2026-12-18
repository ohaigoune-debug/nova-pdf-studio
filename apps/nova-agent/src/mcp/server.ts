/**
 * موصل Claude: خادم MCP (Streamable HTTP بردود JSON) + OAuth 2.1 (تسجيل عميل ديناميكي، PKCE S256)
 * بكلمة سر المالك، على نمط Nova Social الذي يعمل فعلًا مع Claude.
 *
 * من يتصل عبر الموصل = المدير (admin). أدوات بيانات التلميذ المباشرة لا تُعرض هنا:
 * ملخص التلميذ يصل فقط داخل get_review_batch للمحادثات المتحقَّق منها.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { toJsonSchema } from '../ai/schema.js'
import type { Db } from '../db/index.js'
import { TOOLS } from '../policy/catalog.js'
import { executeTool, type CallLogger, type ToolBackend } from './executor.js'
import { runTeacherTool, TEACHER_TOOLS, type TeacherDeps } from '../teacher/mcp.js'

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const b64url = (b: Buffer) => b.toString('base64url')
const randomId = (n: number) => randomBytes(n).toString('base64url').slice(0, n)
const ACCESS_TTL = 30 * 86_400_000
const REFRESH_TTL = 365 * 86_400_000
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const DEFAULT_REDIRECTS = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback']

export interface McpConfig {
  publicUrl: string
  ownerPassword: string
  redirectPrefixes?: string[]
  /** تبويب «أستاذ نوفا الذكي»: أدوات teacher_* (تُعرض دائمًا؛ ترجع خطأ واضحًا إن لم يُضبط مفتاح البوابة) */
  teacher?: TeacherDeps | null
}

/** أدوات الموصل: كل ما يحق للمدير، ما عدا أدوات بيانات التلميذ المباشرة */
export const MCP_TOOLS = TOOLS.filter((t) => (t.callers as readonly string[]).includes('admin') && !t.needsVerifiedStudent && t.name !== 'verify_student_identity')

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

function authorizePage(params: Record<string, string>, error?: string) {
  const hidden = Object.entries(params).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('')
  return `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Nova Agent — ربط Claude</title>
<body style="font-family:system-ui,Tajawal,sans-serif;background:#0F2544;color:#F5EEDF;display:grid;place-items:center;min-height:100vh;margin:0">
<form method="post" action="/oauth/authorize" style="background:#1C3A63;border:1px solid #C29B45;border-radius:16px;padding:28px;max-width:360px;width:90%">
<h1 style="color:#C29B45;font-size:22px;margin:0 0 6px">Nova Agent</h1><p style="margin:0 0 18px;opacity:.85">ربط Claude بالموظف الرقمي لمنصة مدرسة</p>
${error ? `<p style="background:#5a1d1d;padding:10px;border-radius:8px">${esc(error)}</p>` : ''}${hidden}
<input name="password" type="password" autocomplete="current-password" placeholder="كلمة سر المالك" required style="width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:0;margin-bottom:12px">
<button style="width:100%;padding:12px;border:0;border-radius:10px;background:#C29B45;color:#0F2544;font-weight:700">سماح</button></form></body></html>`
}

const AUTH_PARAMS = ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource']

export function createMcp(db: Db, backend: ToolBackend, logger: CallLogger, cfg: McpConfig) {
  const prefixes = cfg.redirectPrefixes?.length ? cfg.redirectPrefixes : DEFAULT_REDIRECTS
  const failures: number[] = []
  const locked = () => {
    const t = Date.now()
    while (failures.length && t - failures[0]! > 15 * 60_000) failures.shift()
    return failures.length >= 10
  }
  const redirectAllowed = (uri: string) => {
    try {
      if (new URL(uri).hash) return false
    } catch {
      return false
    }
    return prefixes.some((p) => uri === p || uri.startsWith(`${p}?`) || uri.startsWith(`${p}/`))
  }
  async function checkAuthorizeParams(q: Record<string, string>) {
    if (q.response_type !== 'code') return 'response_type غير مدعوم'
    const c = (await db.query<{ redirect_uris: string[] }>('SELECT redirect_uris FROM oauth_clients WHERE client_id=$1', [q.client_id ?? ''])).rows[0]
    if (!c) return 'عميل غير معروف'
    if (!c.redirect_uris.includes(q.redirect_uri ?? '')) return 'redirect_uri غير مسجل'
    if (q.code_challenge_method !== 'S256' || !/^[\w-]{43,128}$/.test(q.code_challenge ?? '')) return 'PKCE (S256) مطلوب'
    return null
  }
  async function issueTokens(clientId: string) {
    const access = `naa_${randomId(40)}`
    const refresh = `nar_${randomId(40)}`
    await db.query(`INSERT INTO oauth_tokens (token_hash, kind, client_id, expires_at) VALUES ($1,'access',$2,$3),($4,'refresh',$2,$5)`, [sha(access), clientId, new Date(Date.now() + ACCESS_TTL), sha(refresh), new Date(Date.now() + REFRESH_TTL)])
    await db.query('DELETE FROM oauth_tokens WHERE expires_at < now()')
    return { access_token: access, token_type: 'Bearer', expires_in: Math.floor(ACCESS_TTL / 1000), refresh_token: refresh }
  }
  async function bearerOk(auth: string | undefined) {
    const m = /^Bearer (naa_[\w-]{20,80})$/.exec(auth ?? '')
    if (!m) return false
    const r = await db.query(`UPDATE oauth_tokens SET last_used_at=now() WHERE token_hash=$1 AND kind='access' AND expires_at > now() RETURNING client_id`, [sha(m[1]!)])
    return r.rows.length === 1
  }

  async function handleRpc(msg: any): Promise<object | null> {
    const id = msg?.id
    const reply = (result: unknown) => ({ jsonrpc: '2.0', id, result })
    const error = (code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return error(-32600, 'Invalid Request')
    if (id === undefined) return null // إشعار
    switch (msg.method) {
      case 'initialize': {
        const v = PROTOCOL_VERSIONS.includes(msg.params?.protocolVersion) ? msg.params.protocolVersion : PROTOCOL_VERSIONS[1]
        return reply({
          protocolVersion: v,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'nova-agent', title: 'Nova Agent — الموظف الرقمي لمنصة مدرسة', version: '0.2.0' },
          instructions:
            'أنت المجيب الوحيد في Nova Agent نيابة عن الدكتور حيقون أسامة: الرد الآلي متوقف، ولا يصل التلميذ إلا ما ترسله أنت. للإشراف الدوري: get_review_batch مرة واحدة (فيها لكل محادثة المداخل المعتمدة الأقرب في knowledge)، ثم send_replies_batch مرة واحدة. أجب من قاعدة المعرفة المعتمدة وحدها (knowledge أو get_knowledge_base): كيّف الجواب بلغة التلميذ واختصره دون أن تضيف معلومة ليست فيها، وما لا تجد جوابه فيها لا تجب عنه من عندك أبدًا: escalate=true بملاحظة داخلية للمدير تذكر السؤال (لا يراها الزبون). الرد بلا escalate يُكتب للزبون مباشرة ولا يذكر الأدوات أو المدير أو التحويل. لا تعد بتفعيل أو تمديد أو تخفيض أو استرجاع أو إلغاء: هذه تمر بـ request_admin_approval فقط، ولا يوجد تخفيض في الدورات. لا تذكر سعرًا إلا من get_course_price أو get_current_offers. لا ترسل روابط الدورات أو الدفع: اطلب من التلميذ التسجيل في madrasadz.com ثم الدخول إلى «الكتب والدورات» واختيار دورته. التعليقات العامة تحت المنشورات: list_pending_comments مرة واحدة ثم reply_comments_batch مرة واحدة — ردّ علني قصير ودّي من المعتمد وحده، أو skip=true لما لا يُجاب؛ ما يخص حسابًا أو دفعًا يُدعى صاحبه إلى الخاص. update_knowledge_base لإضافة أجوبة اعتمدها المالك بنفسه فقط. أدوات teacher_* لتبويب «أستاذ نوفا الذكي» وحده (أسئلة التلاميذ تحت الدروس): الشرح فيها من المادة المعتمدة فقط، ولا شرح للدروس في محادثات خدمة الزبائن. ردود قصيرة بلغة التلميذ (الدارجة أو الفصحى أو الفرنسية). كل المواعيد بتوقيت الجزائر.'
        })
      }
      case 'ping':
        return reply({})
      case 'tools/list':
        return reply({
          tools: [
            ...MCP_TOOLS.map((t) => ({ name: t.name, title: t.name, description: t.description, inputSchema: toJsonSchema(t.input), outputSchema: toJsonSchema(t.output), annotations: { readOnlyHint: t.access === 'read', destructiveHint: false } })),
            ...TEACHER_TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: toJsonSchema(t.input), annotations: { readOnlyHint: t.readOnly, destructiveHint: false } }))
          ]
        })
      case 'tools/call': {
        const name = String(msg.params?.name ?? '')
        if (TEACHER_TOOLS.some((t) => t.name === name)) return reply(await runTeacherTool(cfg.teacher ?? null, name, msg.params?.arguments ?? {}))
        if (!MCP_TOOLS.some((t) => t.name === name)) return reply({ isError: true, content: [{ type: 'text', text: JSON.stringify({ error: 'UNKNOWN_TOOL' }) }] })
        const args = msg.params?.arguments ?? {}
        const conv = typeof args.conversationId === 'string' ? args.conversationId : undefined
        const r = await executeTool(name, args, { caller: 'admin', conversationId: conv }, backend, logger, 'claude_mcp')
        return reply({ isError: !r.ok, content: [{ type: 'text', text: r.content }], ...(r.ok ? { structuredContent: JSON.parse(r.content) } : {}) })
      }
      default:
        return error(-32601, 'Method not found')
    }
  }

  const prm = () => ({ resource: `${cfg.publicUrl}/mcp`, authorization_servers: [cfg.publicUrl], bearer_methods_supported: ['header'], resource_name: 'Nova Agent' })
  const asMeta = () => ({
    issuer: cfg.publicUrl,
    authorization_endpoint: `${cfg.publicUrl}/oauth/authorize`,
    token_endpoint: `${cfg.publicUrl}/oauth/token`,
    registration_endpoint: `${cfg.publicUrl}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['nova-agent']
  })

  /** يعيد true إن عالج الطلب */
  return async function route(req: IncomingMessage, res: ServerResponse, url: URL, body: string): Promise<boolean> {
    const p = url.pathname
    if (!(p === '/mcp' || p.startsWith('/oauth/') || p.startsWith('/.well-known/'))) return false
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, mcp-protocol-version, mcp-session-id')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id')
    const send = (status: number, data: unknown, type = 'application/json') => {
      res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' })
      res.end(typeof data === 'string' ? data : JSON.stringify(data))
    }
    if (req.method === 'OPTIONS') return send(204, ''), true
    if (!cfg.ownerPassword) return send(503, { error: 'موصل Claude غير مفعّل (MCP_OWNER_PASSWORD)' }), true

    if (req.method === 'GET' && (p === '/.well-known/oauth-protected-resource' || p === '/.well-known/oauth-protected-resource/mcp')) return send(200, prm()), true
    if (req.method === 'GET' && (p === '/.well-known/oauth-authorization-server' || p === '/.well-known/openid-configuration')) return send(200, asMeta()), true

    if (req.method === 'POST' && p === '/oauth/register') {
      let b: any = {}
      try {
        b = JSON.parse(body || '{}')
      } catch {}
      const uris: string[] = Array.isArray(b.redirect_uris) ? b.redirect_uris.map(String) : []
      if (!uris.length || !uris.every(redirectAllowed)) return send(400, { error: 'invalid_redirect_uri', error_description: 'Only Claude callback URLs are allowed' }), true
      const [{ n }] = (await db.query<{ n: number }>('SELECT count(*)::int n FROM oauth_clients')).rows as [{ n: number }]
      if (n >= 50) await db.query('DELETE FROM oauth_clients WHERE client_id IN (SELECT client_id FROM oauth_clients ORDER BY created_at LIMIT 10)')
      const clientId = `nac_${randomId(24)}`
      await db.query('INSERT INTO oauth_clients (client_id, name, redirect_uris) VALUES ($1,$2,$3)', [clientId, String(b.client_name ?? 'Claude').slice(0, 100), JSON.stringify(uris)])
      return send(201, { client_id: clientId, client_id_issued_at: Math.floor(Date.now() / 1000), redirect_uris: uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], client_name: b.client_name ?? 'Claude' }), true
    }

    if (p === '/oauth/authorize') {
      res.setHeader('X-Frame-Options', 'DENY')
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://claude.ai https://claude.com")
      const q: Record<string, string> = req.method === 'GET' ? Object.fromEntries(url.searchParams) : Object.fromEntries(new URLSearchParams(body))
      const params = Object.fromEntries(AUTH_PARAMS.filter((k) => q[k] !== undefined).map((k) => [k, q[k]!]))
      const problem = await checkAuthorizeParams(q)
      if (problem) return send(400, authorizePage({}, problem).replace(/<input name="password"[\s\S]*?<\/button>/, ''), 'text/html'), true
      if (req.method === 'GET') return send(200, authorizePage(params), 'text/html'), true
      if (locked()) return send(429, authorizePage(params, 'محاولات خاطئة كثيرة — انتظر 15 دقيقة'), 'text/html'), true
      if (!safeEqual(q.password ?? '', cfg.ownerPassword)) {
        failures.push(Date.now())
        return send(401, authorizePage(params, 'كلمة السر غير صحيحة'), 'text/html'), true
      }
      const code = randomId(32)
      await db.query('DELETE FROM oauth_codes WHERE expires_at < now()')
      await db.query('INSERT INTO oauth_codes (code_hash, client_id, redirect_uri, challenge, expires_at) VALUES ($1,$2,$3,$4,$5)', [sha(code), q.client_id, q.redirect_uri, q.code_challenge, new Date(Date.now() + 5 * 60_000)])
      const u = new URL(q.redirect_uri!)
      u.searchParams.set('code', code)
      if (q.state) u.searchParams.set('state', q.state)
      res.writeHead(302, { location: u.toString() })
      res.end()
      return true
    }

    if (req.method === 'POST' && p === '/oauth/token') {
      let b: Record<string, string> = {}
      try {
        b = (req.headers['content-type'] ?? '').includes('json') ? JSON.parse(body || '{}') : Object.fromEntries(new URLSearchParams(body))
      } catch {}
      const bad = (error: string, d: string) => (send(400, { error, error_description: d }), true)
      if (b.grant_type === 'authorization_code') {
        const row = (await db.query<{ code_hash: string; client_id: string; redirect_uri: string; challenge: string; expires_at: Date }>('DELETE FROM oauth_codes WHERE code_hash=$1 RETURNING *', [sha(b.code ?? '')])).rows[0]
        if (!row || new Date(row.expires_at).getTime() < Date.now()) return bad('invalid_grant', 'code expired or invalid')
        if (b.client_id && b.client_id !== row.client_id) return bad('invalid_grant', 'client mismatch')
        if (b.redirect_uri && b.redirect_uri !== row.redirect_uri) return bad('invalid_grant', 'redirect_uri mismatch')
        const verifier = String(b.code_verifier ?? '')
        if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return bad('invalid_grant', 'code_verifier required')
        if (!safeEqual(b64url(createHash('sha256').update(verifier).digest()), row.challenge)) return bad('invalid_grant', 'PKCE failed')
        return send(200, await issueTokens(row.client_id)), true
      }
      if (b.grant_type === 'refresh_token') {
        const row = (await db.query<{ client_id: string; expires_at: Date }>(`DELETE FROM oauth_tokens WHERE token_hash=$1 AND kind='refresh' RETURNING client_id, expires_at`, [sha(b.refresh_token ?? '')])).rows[0]
        if (!row || new Date(row.expires_at).getTime() < Date.now()) return bad('invalid_grant', 'refresh token invalid')
        return send(200, await issueTokens(row.client_id)), true
      }
      return bad('unsupported_grant_type', 'unsupported grant_type')
    }

    if (p === '/mcp') {
      if (!(await bearerOk(req.headers.authorization))) {
        res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${cfg.publicUrl}/.well-known/oauth-protected-resource"`)
        return send(401, { error: 'unauthorized' }), true
      }
      if (req.method !== 'POST') return (res.writeHead(405, { allow: 'POST' }), res.end(), true)
      let msg: any
      try {
        msg = JSON.parse(body)
      } catch {
        return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }), true
      }
      if (Array.isArray(msg)) {
        const out = (await Promise.all(msg.map(handleRpc))).filter(Boolean)
        return out.length ? send(200, out) : (res.writeHead(202), res.end()), true
      }
      const out = await handleRpc(msg)
      return out ? send(200, out) : (res.writeHead(202), res.end()), true
    }
    send(404, { error: 'not_found' })
    return true
  }
}

/** آخر استعمال للموصل (لاختبار اتصال محرك «Claude عبر MCP» في اللوحة) */
export async function claudeMcpLastSeen(db: Db): Promise<Date | null> {
  const r = await db.query<{ t: Date | null }>(`SELECT max(last_used_at) t FROM oauth_tokens WHERE kind='access'`)
  return r.rows[0]?.t ? new Date(r.rows[0].t) : null
}
