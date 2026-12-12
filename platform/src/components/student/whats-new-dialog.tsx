'use client'

import { BellRing, ClipboardList, FileText, ListChecks, PlayCircle } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { dismissWhatsNewAction } from '@/server/actions/whats-new.actions'
import type { WhatsNewItem, WhatsNewKind } from '@/server/services/whats-new.service'

const KIND: Record<WhatsNewKind, { label: string; icon: typeof FileText }> = {
  lesson: { label: 'حصة جديدة', icon: PlayCircle },
  file: { label: 'ملف جديد', icon: FileText },
  homework: { label: 'تمرين جديد', icon: ClipboardList },
  test: { label: 'اختبار جديد', icon: ListChecks },
  content: { label: 'جديد', icon: FileText }
}

/** نافذة «أضاف الأستاذ جديدًا» عند الدخول: «ادخل» يفتح العنصر، و«لاحقًا» يُغلقها فلا تعود لهذه العناصر */
export function WhatsNewDialog({ items, total }: { items: WhatsNewItem[]; total: number }) {
  const router = useRouter()
  const [open, setOpen] = useState(items.length > 0)
  const [, start] = useTransition()
  const close = () => {
    setOpen(false)
    start(async () => {
      await dismissWhatsNewAction(items.map((i) => i.id))
    })
  }
  const go = (href: string) => {
    setOpen(false)
    start(async () => {
      await dismissWhatsNewAction(items.map((i) => i.id))
      router.push(href)
    })
  }
  if (!items.length) return null
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
      <DialogContent className="max-w-md grid-cols-1 [&>*]:min-w-0" data-whats-new>
        <DialogTitle className="flex items-center gap-2 text-xl">
          <BellRing className="size-6 text-primary" /> أضاف الأستاذ جديدًا
        </DialogTitle>
        <DialogDescription>منذ آخر زيارة لك:</DialogDescription>
        <ul className="min-w-0 space-y-2">
          {items.map((i) => {
            const k = KIND[i.kind]
            return (
              <li key={i.id} className="flex min-w-0 items-center gap-3 rounded-xl border bg-card p-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <k.icon className="size-5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-semibold text-primary">{k.label}</span>
                  <span className="line-clamp-2 block break-words font-semibold">{i.title}</span>
                </span>
                <Button size="sm" className="shrink-0" onClick={() => go(i.href)}>
                  ادخل
                </Button>
              </li>
            )
          })}
        </ul>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {total > items.length ? (
            <Button asChild variant="link" className="px-0" onClick={close}>
              <Link href="/student/notifications">عرض الكل ({total})</Link>
            </Button>
          ) : (
            <span />
          )}
          <Button variant="outline" onClick={close}>
            لاحقًا
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
