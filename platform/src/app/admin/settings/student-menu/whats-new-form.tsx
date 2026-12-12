'use client'

import { useActionState } from 'react'
import { FormError, SubmitButton } from '@/components/forms/form-bits'
import { saveWhatsNewAction } from '@/server/actions/whats-new.actions'

/** نافذة «أضاف الأستاذ جديدًا» عند دخول التلميذ */
export function WhatsNewForm({ on }: { on: boolean }) {
  const [state, action] = useActionState(saveWhatsNewAction, null)
  return (
    <form action={action} className="space-y-3">
      <label className="flex min-h-11 items-start gap-3 text-sm">
        <input type="checkbox" name="on" defaultChecked={on} className="mt-0.5 size-5 shrink-0" />
        <span className="min-w-0">
          <span className="block font-bold">نافذة «أضاف الأستاذ جديدًا» عند الدخول</span>
          <span className="mt-1 block leading-relaxed text-muted-foreground">
            حين يدخل التلميذ إلى رئيسيته تظهر له الدروس والملفات والتمارين والاختبارات الجديدة في دوراته منذ آخر زيارة (حتى 3، آخر 21 يومًا)، بزر «ادخل» لكل منها. «لاحقًا» يُغلقها فلا تعود لهذه العناصر.
          </span>
        </span>
      </label>
      <FormError state={state} />
      {state?.ok ? <p className="text-sm text-success" role="status">حُفظ. يسري خلال 15 ثانية على الأكثر.</p> : null}
      <SubmitButton>حفظ</SubmitButton>
    </form>
  )
}
