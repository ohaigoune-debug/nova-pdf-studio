import { ChevronLeft, CreditCard, Flame, GraduationCap, KeyRound, MessageSquareDot, PhoneIncoming, Shuffle } from 'lucide-react'
import Link from 'next/link'

export const dynamic = 'force-dynamic'

const LINKS = [
  { href: '/exec/payments', label: 'الدفع الإلكتروني', hint: 'كل عملية بحالتها ومبلغها', icon: CreditCard },
  { href: '/exec/courses', label: 'الدورات والتفعيل اليدوي', hint: 'فعّل دورة لتلميذ، وانظر مشتركيها', icon: GraduationCap },
  { href: '/exec/courses/codes', label: 'أكواد التفعيل', hint: 'ولّد دفعة، أو ابحث عن كود «مستعمل»', icon: KeyRound },
  { href: '/exec/scope', label: 'طلبات تغيير الشعبة', hint: 'أكّد أو ارفض بسبب', icon: Shuffle },
  { href: '/exec/calls?tab=center', label: 'مركز الاتصال الآلي', hint: 'الواردة، الرسائل الصوتية، ما ينتظر موظفًا', icon: PhoneIncoming },
  { href: '/exec/otp', label: 'رمز التحقق: من لم ينجح', hint: 'طلب الرمز ولم يتحقق: اتصل به وساعده', icon: MessageSquareDot },
  { href: '/exec/watch-risk', label: 'نشاط مشبوه', hint: 'من يشاهد الدروس بسرعة غير عادية', icon: Flame }
]

export default function ExecMorePage() {
  return (
    <ul className="divide-y rounded-xl border bg-card">
      {LINKS.map((l) => (
        <li key={l.href}>
          <Link href={l.href} className="flex items-center gap-3 p-4 active:bg-muted">
            <l.icon className="size-6 shrink-0 text-primary" />
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">{l.label}</span>
              <span className="block text-xs text-muted-foreground">{l.hint}</span>
            </span>
            <ChevronLeft className="size-4 shrink-0 text-muted-foreground" />
          </Link>
        </li>
      ))}
    </ul>
  )
}
