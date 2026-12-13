import Link from 'next/link'
import { redirect } from 'next/navigation'
import { AuthCard } from '@/components/domain/auth-card'
import { Alert } from '@/components/ui/misc'
import { getCurrentActor, homeFor } from '@/server/auth/current-user'
import { getDb } from '@/server/db/client'
import { confirmVerifyToken, peekVerifyToken } from '@/server/services/agent-gateway.service'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'تأكيد هويتك للمساعد الرقمي', robots: { index: false } }

const CHANNEL_AR = { facebook: 'فيسبوك', instagram: 'إنستغرام', platform: 'المنصة' } as const

/**
 * madrasadz.com/agent-verify/{token} — يرسله Nova Agent في الرسائل الخاصة (13 ديسمبر 2026).
 * التلميذ يدخل حسابه في المنصة (بكلمة سره أو OTP المنصة)، ثم يضغط «نعم، هذا أنا».
 * لا يُكتب أي رمز في الدردشة. الرابط صالح 15 دقيقة ومرة واحدة، والمنحة 30 دقيقة للمحادثة نفسها.
 */
export default async function AgentVerifyPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ done?: string; err?: string }> }) {
  const { token } = await params
  const { done, err } = await searchParams
  if (!/^[\w-]{40,60}$/.test(token)) redirect('/')
  if (done === '1')
    return (
      <AuthCard title="✅ تم التأكيد" subtitle="ارجع إلى المحادثة: المساعد الرقمي يستطيع الآن الإجابة عن أسئلتك الخاصة بحسابك لمدة 30 دقيقة.">
        <Alert tone="success">يمكنك إغلاق هذه الصفحة.</Alert>
      </AuthCard>
    )

  const db = await getDb()
  const peek = await peekVerifyToken(db, token)
  if (!peek.valid)
    return (
      <AuthCard title="انتهت صلاحية الرابط" subtitle="اطلب من المساعد الرقمي رابطًا جديدًا في المحادثة.">
        <Alert tone="warning">الرابط يعمل مرة واحدة خلال 15 دقيقة.</Alert>
      </AuthCard>
    )

  const actor = await getCurrentActor()
  if (!actor) redirect(`/login?next=${encodeURIComponent(`/agent-verify/${token}`)}`)
  if (actor.role !== 'STUDENT')
    return (
      <AuthCard title="هذا الرابط للتلاميذ" subtitle="سجّل الدخول بحساب التلميذ المعني.">
        <Link href={homeFor(actor.role)} className="font-bold underline">
          العودة
        </Link>
      </AuthCard>
    )

  async function confirm() {
    'use server'
    const a = await getCurrentActor()
    if (!a) redirect(`/login?next=${encodeURIComponent(`/agent-verify/${token}`)}`)
    try {
      await confirmVerifyToken(await getDb(), a, token)
    } catch {
      redirect(`/agent-verify/${token}?err=1`)
    }
    redirect(`/agent-verify/${token}?done=1`)
  }

  return (
    <AuthCard title="تأكيد هويتك للمساعد الرقمي" subtitle={`طلب المساعد الرقمي لمنصة مدرسة في ${CHANNEL_AR[peek.channel]} الاطلاع على اشتراكك وطلباتك للإجابة عن سؤالك.`}>
      <div className="space-y-4">
        {err ? <Alert tone="destructive">تعذّر التأكيد، اطلب رابطًا جديدًا.</Alert> : null}
        <p className="text-sm leading-7">
          أنت مسجّل باسم <strong>{actor.fullName}</strong>. إن كنت أنت من يراسلنا الآن فاضغط «نعم، هذا أنا». لن نطلب منك أي رمز في الدردشة.
        </p>
        <form action={confirm}>
          <button type="submit" className="w-full rounded-xl bg-primary px-4 py-3 font-bold text-primary-foreground">
            نعم، هذا أنا
          </button>
        </form>
        <p className="text-xs text-muted-foreground">إن لم تكن أنت من يراسلنا فأغلق هذه الصفحة فقط.</p>
      </div>
    </AuthCard>
  )
}
