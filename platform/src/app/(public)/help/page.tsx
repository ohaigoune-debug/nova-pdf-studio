import { CheckCircle2, KeyRound, LifeBuoy, PackageSearch, Smartphone } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@/components/ui/button'

export const metadata: Metadata = { title: 'كيف أفعّل دورتي؟' }

/** خطوات طلب الدورة وتفعيلها — الرابط الذي يصل المتصل في رسالة مركز الاتصال (madrasadz.com/help) */
const STEPS: ReadonlyArray<readonly [string, string]> = [
  ['اطلب الدورة', 'من «الكتب والدورات» اختر العرض، واكتب اسمك ورقم هاتفك وولايتك، ثم أكّد الطلب بالرمز الذي يصلك في رسالة.'],
  ['أكّد بالمكالمة', 'يتصل بك مركز الاتصال آليًا: استمع واضغط 1 للتأكيد.'],
  ['استلم طردك', 'تصلك رسالة حين يصل الطرد إلى المكتب أو يخرج للتوصيل. تدفع عند الاستلام.'],
  ['تتفعّل الدورة وحدها', 'بعد تسجيل الطرد «مُسلَّمًا» تتفعّل الدورة في حسابك خلال دقائق (حتى 20 دقيقة تقريبًا). ادخل من «دوراتي».'],
  ['ليس لك حساب؟', 'تصلك رسالة فيها رمز: أنشئ حسابك بالرقم نفسه ثم أدخل الرمز في صفحة «عندك كود؟».']
]

export default function HelpPage() {
  return (
    <article dir="rtl" className="container max-w-2xl space-y-8 py-10">
      <header className="space-y-2">
        <h1 className="font-display text-3xl font-bold sm:text-4xl">كيف أفعّل دورتي؟</h1>
        <p className="text-muted-foreground">خمس خطوات من الطلب إلى المشاهدة.</p>
      </header>

      <ol className="space-y-3">
        {STEPS.map(([title, body], i) => (
          <li key={title} className="flex gap-3 rounded-xl border bg-card p-4">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary font-bold text-primary-foreground">{i + 1}</span>
            <span className="space-y-1">
              <span className="block font-bold">{title}</span>
              <span className="block leading-relaxed text-muted-foreground">{body}</span>
            </span>
          </li>
        ))}
      </ol>

      <section className="space-y-3 rounded-xl border border-warning/40 bg-warning/5 p-4">
        <h2 className="flex items-center gap-2 font-bold">
          <Smartphone className="size-5" /> قبل المشاهدة
        </h2>
        <ul className="space-y-1 leading-relaxed text-muted-foreground [&_li]:ms-5 [&_li]:list-disc">
          <li>
            <strong className="text-foreground">الآيفون والآيباد:</strong> افتح المنصة من <strong className="text-foreground">Safari</strong>.
          </li>
          <li>
            <strong className="text-foreground">أندرويد والحاسوب:</strong> افتحها من <strong className="text-foreground">Chrome</strong>.
          </li>
          <li>لا تفتحها من داخل إنستغرام أو فيسبوك أو تيك توك: انسخ الرابط وافتحه في المتصفح.</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="flex items-center gap-2 font-bold">
          <CheckCircle2 className="size-5 text-success" /> استلمت ولم تتفعّل الدورة؟
        </h2>
        <p className="leading-relaxed text-muted-foreground">انتظر 20 دقيقة ثم سجّل الخروج وادخل من جديد. إن بقيت غير مفعّلة، تتبّع طلبيتك أو راسلنا من الدعم.</p>
        <div className="flex flex-wrap gap-2">
          <Button asChild>
            <Link href="/track">
              <PackageSearch className="size-4" /> تتبّع طلبيتي
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/code">
              <KeyRound className="size-4" /> عندك كود؟ فعّله هنا
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/student/support">
              <LifeBuoy className="size-4" /> الشكاوى والدعم
            </Link>
          </Button>
        </div>
      </section>
    </article>
  )
}
