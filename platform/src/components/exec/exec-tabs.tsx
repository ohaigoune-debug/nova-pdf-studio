'use client'

import { Home, LayoutGrid, MessageSquareWarning, PhoneCall, Users } from 'lucide-react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { cn } from '@/lib/utils'

const TABS = [
  { href: '/exec', label: 'الرئيسية', icon: Home },
  { href: '/exec/calls', label: 'الاتصال', icon: PhoneCall },
  { href: '/exec/students', label: 'التلاميذ', icon: Users },
  { href: '/exec/support', label: 'الشكاوى', icon: MessageSquareWarning },
  { href: '/exec/more', label: 'المزيد', icon: LayoutGrid }
]
/** «المزيد» يضمّ صفحاته الفرعية */
const MORE = ['/exec/more', '/exec/payments', '/exec/courses', '/exec/scope', '/exec/otp', '/exec/watch-risk']

/** شريط سفلي بخمسة أبواب في متناول الإبهام (تطبيق المدير التنفيذي) */
export function ExecTabs() {
  const path = usePathname()
  return (
    <nav className="fixed inset-x-0 bottom-0 z-20 border-t bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
      <div className="mx-auto grid max-w-2xl grid-cols-5">
        {TABS.map((t) => {
          const on = t.href === '/exec' ? path === '/exec' : t.href === '/exec/more' ? MORE.some((p) => path.startsWith(p)) : path.startsWith(t.href)
          return (
            <Link key={t.href} href={t.href} className={cn('flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-semibold', on ? 'text-primary' : 'text-muted-foreground')}>
              <t.icon className="size-5" />
              {t.label}
            </Link>
          )
        })}
      </div>
    </nav>
  )
}
