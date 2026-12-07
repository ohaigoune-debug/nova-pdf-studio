'use client'

import { PhoneCall } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'
import { setStorePolicyAction } from '@/server/actions/otp.actions'

/** مفتاح فوري للتأكيد المزدوج (رسالة ثم مكالمة). الإيقاف يعيد السلوك القديم: الرسالة وحدها تؤكّد الطلب. */
export function CallConfirmToggle({ initial }: { initial: boolean }) {
  const router = useRouter()
  const [on, setOn] = useState(initial)
  const [pending, start] = useTransition()
  const flip = () =>
    start(async () => {
      const r = await setStorePolicyAction({ callAfterOtp: !on })
      if (r.ok) {
        setOn(r.data.callAfterOtp)
        toast('success', r.data.callAfterOtp ? 'فُعّل التأكيد المزدوج' : 'أُوقف التأكيد المزدوج: الرسالة وحدها تؤكّد')
        router.refresh()
      } else toast('error', 'تعذّر التغيير')
    })
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
      <PhoneCall className="size-5" />
      <div className="flex-1 text-sm">
        <div className="font-semibold">التأكيد المزدوج (رسالة ثم مكالمة)</div>
        <div className="text-muted-foreground">إن حدثت مشكلة اضغط للإيقاف فوراً؛ الطلبات الجديدة تُؤكَّد بالرسالة وحدها.</div>
      </div>
      <Badge variant={on ? 'success' : 'muted'}>{on ? 'مُفعَّل' : 'متوقف'}</Badge>
      <Button type="button" variant={on ? 'destructive' : 'default'} disabled={pending} onClick={flip}>
        {on ? 'إيقاف الآن' : 'تشغيل'}
      </Button>
    </div>
  )
}
