/**
 * حفظ رموز الصفحات دون أن تمرّ بالدردشة ولا تظهر على الشاشة.
 *
 *   read -rsp 'الصق الرمز: ' T; echo; printf '%s' "$T" | docker exec -i nova-agent-nova-agent-1 node dist/tools/page-token.js 111 222; unset T
 *
 * يقبل رمز صفحة (زر «إنشاء» في إعدادات Messenger API) أو رمز مستخدم (Graph API Explorer):
 * رمز المستخدم يُستبدل برمز طويل الأمد ثم تُجلب منه رموز الصفحات (لا تنتهي صلاحيتها).
 * الأرقام بعد الأمر = الصفحات المسموح بحفظها فقط (غيرها يُتجاهل). --list يعرض المحفوظ.
 * ig=<صفحة>:<حساب إنستغرام> يربط الحساب يدويًّا إن لم يسمح الرمز بقراءته.
 */
import { createDb } from '../db/index.js'
import { keyFromEnv, listPages, savePageToken } from '../meta/tokens.js'

const env = (k: string, d = '') => process.env[k] ?? d
const V = env('META_GRAPH_VERSION', 'v23.0')

async function get(path: string, token: string): Promise<any> {
  const res = await fetch(`https://graph.facebook.com/${V}/${path}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) })
  const j: any = await res.json().catch(() => ({}))
  if (!res.ok || j.error) throw new Error(`Graph: ${j.error?.message ?? res.status}`)
  return j
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const c of process.stdin) chunks.push(c as Buffer)
  return Buffer.concat(chunks).toString('utf8').trim()
}

async function main() {
  const args = process.argv.slice(2)
  const db = await createDb(env('DATABASE_URL'))
  if (args.includes('--list')) {
    const rows = await listPages(db)
    console.log(rows.length ? rows.map((r) => `✓ ${r.page_name ?? '?'} (${r.page_id})${r.ig_user_id ? ` + إنستغرام ${r.ig_user_id}` : ''}`).join('\n') : 'لا رموز محفوظة بعد')
    await db.close()
    return
  }
  const key = keyFromEnv(env('TOKEN_ENCRYPTION_KEY'))
  if (!key) throw new Error('TOKEN_ENCRYPTION_KEY غير مضبوط في .env (32 بايت base64)')
  const allow = new Set(args.filter((a) => /^\d+$/.test(a)))
  const token = await readStdin()
  if (token.length < 30) throw new Error('لم يصل رمز (هل لصقته؟)')

  // نوع الرمز من debug_token (برمز التطبيق) — لا يحتاج أي صلاحية على الصفحة
  const appId = env('META_APP_ID')
  const secret = env('META_APP_SECRET')
  type P = { id: string; name: string | null; access_token: string; instagram_business_account?: { id: string } }
  let info: { type?: string; profile_id?: string; scopes?: string[]; is_valid?: boolean } = {}
  if (appId && secret) {
    const q = new URLSearchParams({ input_token: token, access_token: `${appId}|${secret}` })
    const r = await fetch(`https://graph.facebook.com/${V}/debug_token?${q}`, { signal: AbortSignal.timeout(20_000) })
    info = (((await r.json().catch(() => ({}))) as any).data ?? {}) as typeof info
    if (info.is_valid === false) throw new Error('الرمز غير صالح أو منتهي')
  }
  const igArg = new Map(args.filter((a) => a.startsWith('ig=')).map((a) => a.slice(3).split(':') as [string, string]))
  let pages: P[]
  if (info.type === 'PAGE' || (!info.type && !(await get('me/accounts?limit=1', token).then(() => true).catch(() => false)))) {
    const id = info.profile_id ?? (await get('me?fields=id', token)).id
    const name = await get('me?fields=name', token).then((j) => j.name as string).catch(() => null)
    const ig = await get(`${id}?fields=instagram_business_account`, token).then((j) => j.instagram_business_account).catch(() => undefined)
    pages = [{ id, name, access_token: token, instagram_business_account: ig ?? (igArg.get(id) ? { id: igArg.get(id)! } : undefined) }]
  } else {
    // رمز مستخدم ⇒ طويل الأمد ⇒ رموز صفحات دائمة
    let userToken = token
    if (appId && secret) {
      const q = new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: appId, client_secret: secret, fb_exchange_token: token })
      const r = await fetch(`https://graph.facebook.com/${V}/oauth/access_token?${q}`, { signal: AbortSignal.timeout(20_000) })
      const j: any = await r.json().catch(() => ({}))
      if (j.access_token) userToken = j.access_token
    }
    pages = (await get('me/accounts?fields=id,name,access_token,instagram_business_account&limit=100', userToken)).data ?? []
  }
  if (info.scopes && !info.scopes.includes('pages_messaging')) console.log('⚠ الرمز لا يحمل صلاحية pages_messaging: قد يفشل الإرسال')

  let saved = 0
  for (const p of pages) {
    if (allow.size && !allow.has(p.id)) {
      console.log(`– تُجوهلت: ${p.name} (${p.id})`)
      continue
    }
    await savePageToken(db, key, { pageId: p.id, pageName: p.name, igUserId: p.instagram_business_account?.id ?? null, token: p.access_token })
    console.log(`✓ حُفظت: ${p.name ?? 'صفحة'} (${p.id})${p.instagram_business_account ? ` + إنستغرام ${p.instagram_business_account.id}` : ''}`)
    saved++
  }
  console.log(saved ? `انتهى: ${saved} صفحة. الردود المعلّقة تُرسل خلال ثوانٍ.` : 'لم تُحفظ أي صفحة — تأكد أن الرمز يخص صفحاتك.')
  await db.close()
}

main().catch((e) => {
  console.error('✗', (e as Error).message)
  process.exit(1)
})
