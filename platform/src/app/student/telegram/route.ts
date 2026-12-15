export const dynamic = 'force-dynamic'

import { getCurrentActor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { createTelegramLink } from '@/server/services/telegram-link.service'

/**
 * GET /student/telegram — زر «اربط تليغرام» (15 ديسمبر 2026).
 * رمز جديد لمرة واحدة (15 دقيقة) ثم تحويل إلى البوت: t.me/<البوت>?start=<الرمز>.
 */
export async function GET(req: Request) {
  const back = (path: string) => Response.redirect(new URL(path, req.url), 303)
  const actor = await getCurrentActor()
  if (!actor) return back(`/login?next=${encodeURIComponent('/student')}`)
  if (actor.role !== 'STUDENT') return back('/')
  try {
    const { url } = await createTelegramLink(await getDb(), actor)
    return new Response(null, { status: 303, headers: { location: url, 'cache-control': 'no-store' } })
  } catch {
    return back('/student')
  }
}
