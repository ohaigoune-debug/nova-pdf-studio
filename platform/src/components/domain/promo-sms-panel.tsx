'use client'

import { Send, Trash2 } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useActionState, useEffect, useRef, useState, useTransition } from 'react'
import { FormError, SubmitButton, fieldError } from '@/components/forms/form-bits'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/ui/label'
import { toast } from '@/components/ui/toast'
import { addOptOutAction, clearBulkKeyAction, previewPromoAction, saveBulkKeyAction, sendPromoAction, testPromoAction } from '@/server/actions/promo-sms.actions'
import type { PromoPreview } from '@/server/services/promo-sms.service'

interface Props {
  bulk: { configured: boolean; hint: string | null; unusable: boolean }
  courses: { id: string; title: string }[]
  streams: { id: string; name: string }[]
  optOutCount: number
}

type Kind = 'ALL' | 'COURSE' | 'STREAM'

export function PromoSmsPanel({ bulk, courses, streams, optOutCount }: Props) {
  const router = useRouter()
  const [kind, setKind] = useState<Kind>('ALL')
  const [courseId, setCourseId] = useState(courses[0]?.id ?? '')
  const [streamId, setStreamId] = useState(streams[0]?.id ?? '')
  const [text, setText] = useState('')
  const [phone, setPhone] = useState('')
  const [optPhone, setOptPhone] = useState('')
  const [preview, setPreview] = useState<PromoPreview | null>(null)
  const [pending, start] = useTransition()
  const [state, action] = useActionState(saveBulkKeyAction, null)
  const form = useRef<HTMLFormElement>(null)

  useEffect(() => {
    if (state?.ok) {
      toast('success', `حُفظ توكن Bulk (…${state.data.hint})`)
      form.current?.reset()
      router.refresh()
    }
  }, [state, router])

  const audience = () => (kind === 'COURSE' ? { kind, courseId } : kind === 'STREAM' ? { kind, streamId } : { kind })
  const run = (fn: () => Promise<void>) => start(() => void fn())

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            توكن مسار Bulk
            {bulk.configured ? <Badge variant="success">مضبوط …{bulk.hint}</Badge> : <Badge variant="muted">غير مضبوط</Badge>}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">يُنشأ في NetBeOpen بمسار «Bulk/standard» (غير توكن OTP). لا يُستعمل توكن OTP للترويج أبداً.</p>
          {bulk.unusable ? <p className="text-sm text-destructive">التوكن المخزَّن لا يُفكّ تشفيره: ألصقه من جديد.</p> : null}
          <form ref={form} action={action} className="flex flex-wrap items-end gap-2">
            <Field label="التوكن" error={fieldError(state, 'apiKey')}>
              <Input name="apiKey" type="password" autoComplete="off" dir="ltr" placeholder="spp_…" />
            </Field>
            <SubmitButton>حفظ</SubmitButton>
            {bulk.configured ? (
              <Button type="button" variant="outline" disabled={pending} onClick={() => run(async () => { const r = await clearBulkKeyAction(); if (r.ok) { toast('success', 'حُذف التوكن'); router.refresh() } })}>
                <Trash2 className="size-4" /> حذف
              </Button>
            ) : null}
          </form>
          <FormError state={state} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>رسالة ترويجية</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <select className="h-10 rounded-md border bg-background px-3 text-sm" value={kind} onChange={(e) => { setKind(e.target.value as Kind); setPreview(null) }}>
              <option value="ALL">كل التلاميذ (هاتف مؤكَّد)</option>
              <option value="COURSE">مشتركو دورة</option>
              <option value="STREAM">تلاميذ شعبة</option>
            </select>
            {kind === 'COURSE' ? (
              <select className="h-10 rounded-md border bg-background px-3 text-sm" value={courseId} onChange={(e) => { setCourseId(e.target.value); setPreview(null) }}>
                {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
              </select>
            ) : null}
            {kind === 'STREAM' ? (
              <select className="h-10 rounded-md border bg-background px-3 text-sm" value={streamId} onChange={(e) => { setStreamId(e.target.value); setPreview(null) }}>
                {streams.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            ) : null}
          </div>
          <textarea className="min-h-28 w-full rounded-md border bg-background p-3 text-sm" maxLength={600} placeholder="نص الرسالة… (أضف في آخرها: للإلغاء أرسل STOP)" value={text} onChange={(e) => { setText(e.target.value); setPreview(null) }} />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" disabled={pending || text.trim().length < 5} onClick={() => run(async () => {
              const r = await previewPromoAction({ audience: audience() as never, text })
              if (r.ok) setPreview(r.data); else toast('error', 'تعذّرت المعاينة')
            })}>معاينة العدد والتكلفة</Button>
            {preview ? (
              <span className="text-sm">
                {preview.recipients} مستلم · {preview.length} حرفاً = {preview.segments} رسالة لكل مستلم · الإجمالي {preview.totalSegments} رسالة
                {preview.skippedOptOut ? ` · استُبعد ${preview.skippedOptOut} (إلغاء الاشتراك)` : ''}
                {preview.skippedInvalid ? ` · ${preview.skippedInvalid} رقم غير صالح` : ''}
              </span>
            ) : null}
          </div>
          {preview?.overLimit ? <p className="text-sm text-destructive">العدد يتجاوز السقف المسموح في إرسال واحد؛ ضيّق الجمهور.</p> : null}

          <div className="flex flex-wrap items-end gap-2 border-t pt-4">
            <Field label="رقمك للتجربة">
              <Input dir="ltr" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="05XXXXXXXX" />
            </Field>
            <Button type="button" variant="outline" disabled={pending || !bulk.configured} onClick={() => run(async () => {
              const r = await testPromoAction({ phone, text })
              toast(r.ok ? 'success' : 'error', r.ok ? 'أُرسلت التجربة' : r.error.message)
            })}>إرسال تجربة إلى رقمي</Button>
            <Button type="button" disabled={pending || !bulk.configured || !preview || preview.recipients === 0 || preview.overLimit} onClick={() => run(async () => {
              if (!preview) return
              if (!window.confirm(`سيُرسَل النص إلى ${preview.recipients} مستلم. تأكيد؟`)) return
              const r = await sendPromoAction({ audience: audience() as never, text, expectedRecipients: preview.recipients })
              if (r.ok) { toast('success', `أُرسل إلى ${r.data.recipients} مستلم`); setPreview(null) } else toast('error', r.error.code === 'SMS_SEND_FAILED' ? `لم يُرسل: ${r.error.message}` : 'لم يُرسل: أعد المعاينة وتأكد من التوكن')
            })}>
              <Send className="size-4" /> إرسال للجميع
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>إلغاء الاشتراك ({optOutCount})</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-2">
          <Field label="رقم طلب عدم الإزعاج">
            <Input dir="ltr" value={optPhone} onChange={(e) => setOptPhone(e.target.value)} placeholder="05XXXXXXXX" />
          </Field>
          <Button type="button" variant="outline" disabled={pending} onClick={() => run(async () => {
            const r = await addOptOutAction({ phone: optPhone })
            if (r.ok) { toast('success', 'أُضيف للقائمة'); setOptPhone(''); router.refresh() } else toast('error', 'رقم غير صالح')
          })}>إضافة</Button>
        </CardContent>
      </Card>
    </div>
  )
}
