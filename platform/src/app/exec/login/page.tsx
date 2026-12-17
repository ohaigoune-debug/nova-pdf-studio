import { BriefcaseBusiness } from 'lucide-react'
import { redirect } from 'next/navigation'
import { ExecLoginForm } from '@/components/exec/exec-login-form'
import { getCurrentActor } from '@/server/auth/current-user'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'دخول — المدير التنفيذي' }

/** دخول تطبيق المدير التنفيذي: الهاتف (أو البريد) وكلمة السر، ثم الرئيسية مباشرة */
export default async function ExecLoginPage() {
  const actor = await getCurrentActor()
  if (actor && (actor.role === 'EXECUTIVE' || actor.role === 'SUPER_ADMIN')) redirect('/exec')
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">
      <div className="w-full max-w-sm space-y-6">
        <div className="space-y-2 text-center">
          <span className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
            <BriefcaseBusiness className="size-7" />
          </span>
          <h1 className="text-xl font-bold">مدرسة — المدير التنفيذي</h1>
          <p className="text-sm text-muted-foreground">ادخل برقم هاتفك وكلمة السر التي أعطتك إياها الإدارة.</p>
        </div>
        {actor ? <p className="rounded-md border bg-card p-3 text-center text-sm">هذا التطبيق للمدير التنفيذي فقط. أنت داخل بحساب آخر: اخرج منه أولًا من الموقع.</p> : <ExecLoginForm />}
      </div>
    </main>
  )
}
