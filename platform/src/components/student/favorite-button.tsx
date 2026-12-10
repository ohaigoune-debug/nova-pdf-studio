'use client'

import { Heart } from 'lucide-react'
import { useState, useTransition } from 'react'
import { toast } from '@/components/ui/toast'
import { cn } from '@/lib/utils'
import { toggleLessonFavoriteAction } from '@/server/actions/favorites.actions'

/** قلب المفضلة في صفحة الدرس: يتبدّل فورًا ثم يُثبَّت من الخادم */
export function FavoriteButton({ contentId, initial }: { contentId: string; initial: boolean }) {
  const [on, setOn] = useState(initial)
  const [pending, start] = useTransition()
  const toggle = () =>
    start(async () => {
      setOn(!on)
      const r = await toggleLessonFavoriteAction(contentId)
      if (!r.ok) {
        setOn(on)
        toast('error', r.error.message)
        return
      }
      setOn(r.data.favorite)
      toast('success', r.data.favorite ? 'أُضيف إلى المفضلة' : 'أُزيل من المفضلة')
    })
  return (
    <button
      type="button"
      onClick={toggle}
      disabled={pending}
      aria-pressed={on}
      aria-label={on ? 'إزالة من المفضلة' : 'إضافة إلى المفضلة'}
      className={cn('inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm font-semibold transition-colors', on ? 'border-rose-500/50 bg-rose-500/10 text-rose-500' : 'text-muted-foreground hover:text-foreground')}
    >
      <Heart className={cn('size-5', on && 'fill-current')} aria-hidden />
      {on ? 'في المفضلة' : 'أضف إلى المفضلة'}
    </button>
  )
}
