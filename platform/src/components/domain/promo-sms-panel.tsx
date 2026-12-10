'use client'

import { RefreshCw, Send, Trash2, Wallet } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useActionState, useEffect, useRef, useState, useTransition } from 'react'
import { FormError, SubmitButton, fieldError } from '@/components/forms/form-bits'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/ui/label'
import { toast } from '@/components/ui/toast'
import { addOptOutAction, clearBulkKeyAction, previewPromoAction, saveBulkKeyAction, sendPromoAction, smsBalanceAction, testPromoAction } from '@/server/actions/promo-sms.actions'
import type { SmsBalance } from '@/server/lib/sms'
import type { PromoPreview } from '@/server/services/promo-sms.service'

interface Props {
  bulk: { configured: boolean; hint: string | null; unusable: boolean }
  courses: { id: string; title: string }[]
  streams: { id: string; name: string }[]
  wilayas: { id: string; code: string; name: string; students: number }[]
  optOutCount: number
  balance: SmsBalance
  history: { rows: { at: string; audience: string; recipients: number; segments: number | null }[]; monthSegments: number; monthRecipients: number }
}

type Kind = 'ALL' | 'COURSE' | 'STREAM' | 'WILAYA' | 'PHONES'

/** قوالب جاهزة قصيرة (رسالة عربية واحدة = 70 حرفًا) */
const TEMPLATES: ReadonlyArray<readonly [string, string]> = [
  ['الاشتراك السنوي', 'الاشتراك السنوي في اللغة العربية بـ6900 دج مع كتب الخباش. madrasadz.com'],
  ['الفصلان 2 و3', 'دورة الفصلين الثاني والثالث بـ2500 دج فقط. سجّل الآن: madrasadz.com'],
  ['حصة مباشرة', 'حصة مباشرة جديدة الليلة على منصة مدرسة. لا تفوّتها! madrasadz.com'],
  ['درس جديد', 'نُشر درس جديد في دورتك على منصة مدرسة. ادخل الآن: madrasadz.com']
]

/** نفس حساب الخادم: عربي = 70 حرفًا للرسالة الواحدة ثم 67 */
function segmentsOf(text: string): { length: number; segments: number; per: number } {
  const length = Array.from(text.trim()).length
  const unicode = /[^\x00-\x7F]/.test(text)
  const single = unicode ? 70 : 160
  const multi = unicode ? 67 : 153
  return { length, segments: length === 0 ? 0 : length <= single ? 1 : Math.ceil(length / multi), per: single }
}

const phonesOf = (raw: string) => raw.split(/[\s,،;]+/).map((x) => x.trim()).filter(Boolean)

export function PromoSmsPanel({ bulk, courses, streams, wilayas, optOutCount, balance: initialBalance, history }: Props) {
  const router = useRouter()
  const [kind, setKind] = useState<Kind>('ALL')
  const [courseId, setCourseId] = useState(courses[0]?.id ?? '')
  const [streamId, setStreamId] = useState(streams[0]?.id ?? '')
  const [text, setText] = useState('')
  const [manual, setManual] = useState('')
  const [wilayaId, setWilayaId] = useState(wilayas.find((w) => w.students > 0)?.id ?? wilayas[0]?.id ?? '')
  const [wilayaCourse, setWilayaCourse] = useState('')
  const [balance, setBalance] = useState<SmsBalance>(initialBalance)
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

  const audience = () => (kind === 'COURSE' ? { kind, courseId } : kind === 'STREAM' ? { kind, streamId } : kind === 'WILAYA' ? { kind, wilayaId, courseId: wilayaCourse || null } : kind === 'PHONES' ? { kind, phones: phonesOf(manual) } : { kind })
  const seg = segmentsOf(text)
  const after = balance.ok && preview ? balance.value - preview.totalSegments : null
  const short = after !== null && after < 0
  const run = (fn: () => Promise<void>) => start(() => void fn())

  return (
    <div className="space-y-6">
      {/* العدّاد: رصيد NetBeOpen كما تعطيه البوابة، وما أُرسل هذا الشهر من سجل المنصة */}
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
          <span className="flex items-center gap-3">
            <span className="flex size-11 items-center justify-center rounded-xl bg-primary/10 text-primary"><Wallet className="size-6" /></span>
            <span>
              <span className="block text-xs text-muted-foreground">رصيد الرسائل المتبقي (NetBeOpen)</span>
              {balance.ok ? <span className="block text-2xl font-extrabold tabular-nums">{balance.value.toLocaleString('fr-DZ')}</span> : <span className="block text-sm text-warning">{balance.reason}</span>}
            </span>
          </span>
          <span className="text-sm text-muted-foreground">
            هذا الشهر: <strong className="tabular-nums text-foreground">{history.monthSegments}</strong> رسالة إلى <strong className="tabular-nums text-foreground">{history.monthRecipients}</strong> مستلم
          </span>
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => run(async () => { const r = await smsBalanceAction(true); if (r.ok) setBalance(r.data) })}>
            <RefreshCw className="size-4" /> تحديث الرصيد
          </Button>
        </CardContent>
      </Card>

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
              <option value="WILAYA">تلاميذ ولاية</option>
              <option value="PHONES">رقم واحد أو أرقام محددة</option>
            </select>
            {kind === 'COURSE' ? (
              <select className="h-10 rounded-md border bg-background px-3 text-sm" value={courseId} onChange={(e) => { setCourseId(e.target.value); setPreview(null) }}>
                {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
              </select>
            ) : null}
            {kind === 'WILAYA' ? (
              <>
                <select className="h-10 rounded-md border bg-background px-3 text-sm" value={wilayaId} onChange={(e) => { setWilayaId(e.target.value); setPreview(null) }}>
                  {wilayas.map((w) => <option key={w.id} value={w.id}>{String(w.code).padStart(2, '0')} — {w.name} ({w.students})</option>)}
                </select>
                <select className="h-10 rounded-md border bg-background px-3 text-sm" value={wilayaCourse} onChange={(e) => { setWilayaCourse(e.target.value); setPreview(null) }}>
                  <option value="">كل تلاميذ الولاية</option>
                  {courses.map((c) => <option key={c.id} value={c.id}>مشتركو: {c.title}</option>)}
                </select>
              </>
            ) : null}
            {kind === 'STREAM' ? (
              <select className="h-10 rounded-md border bg-background px-3 text-sm" value={streamId} onChange={(e) => { setStreamId(e.target.value); setPreview(null) }}>
                {streams.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            ) : null}
          </div>
          {kind === 'PHONES' ? (
            <div className="space-y-1">
              <textarea className="min-h-20 w-full rounded-md border bg-background p-3 text-sm" dir="ltr" placeholder={'0550000000\n0660000000'} value={manual} onChange={(e) => { setManual(e.target.value); setPreview(null) }} />
              <p className="text-xs text-muted-foreground">رقم في كل سطر (حتى 200). {phonesOf(manual).length ? `${phonesOf(manual).length} رقم` : ''}</p>
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <span className="self-center text-xs text-muted-foreground">قوالب جاهزة:</span>
            {TEMPLATES.map(([label, body]) => (
              <Button key={label} type="button" size="sm" variant="secondary" onClick={() => { setText(body); setPreview(null) }}>{label}</Button>
            ))}
            <Button type="button" size="sm" variant="ghost" onClick={() => { if (!text.includes('STOP')) setText((t) => `${t.trim()} للإلغاء أرسل STOP`); setPreview(null) }}>+ للإلغاء أرسل STOP</Button>
          </div>
          <textarea className="min-h-28 w-full rounded-md border bg-background p-3 text-sm" maxLength={600} placeholder="نص الرسالة… (أضف في آخرها: للإلغاء أرسل STOP)" value={text} onChange={(e) => { setText(e.target.value); setPreview(null) }} />
          <p className={`text-xs ${seg.segments > 1 ? 'text-warning' : 'text-muted-foreground'}`}>
            {seg.length} حرفًا = {seg.segments} رسالة لكل مستلم (الرسالة الواحدة {seg.per} حرفًا){seg.segments > 1 ? ' — قصّر النص ليصير رسالة واحدة ويقلّ الاستهلاك' : ''}
          </p>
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
          {after !== null ? (
            <p className={`text-sm ${short ? 'text-destructive' : 'text-success'}`}>
              {short ? `الرصيد لا يكفي: تحتاج ${preview!.totalSegments} رسالة والمتبقي ${balance.ok ? balance.value : 0}. اشحن الحساب أولًا.` : `الرصيد بعد الإرسال: ${after.toLocaleString('fr-DZ')} رسالة`}
            </p>
          ) : null}

          <div className="flex flex-wrap items-end gap-2 border-t pt-4">
            <Field label="رقمك للتجربة">
              <Input dir="ltr" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="05XXXXXXXX" />
            </Field>
            <Button type="button" variant="outline" disabled={pending || !bulk.configured} onClick={() => run(async () => {
              const r = await testPromoAction({ phone, text })
              toast(r.ok ? 'success' : 'error', r.ok ? 'أُرسلت التجربة' : r.error.message)
            })}>إرسال تجربة إلى رقمي</Button>
            <Button type="button" disabled={pending || !bulk.configured || !preview || preview.recipients === 0 || preview.overLimit || short} onClick={() => run(async () => {
              if (!preview) return
              if (!window.confirm(`سيُرسَل النص إلى ${preview.recipients} مستلم. تأكيد؟`)) return
              const r = await sendPromoAction({ audience: audience() as never, text, expectedRecipients: preview.recipients })
              if (r.ok) { toast('success', `أُرسل إلى ${r.data.recipients} مستلم`); setPreview(null); const b = await smsBalanceAction(true); if (b.ok) setBalance(b.data); router.refresh() } else toast('error', r.error.code === 'SMS_SEND_FAILED' ? `لم يُرسل: ${r.error.message}` : 'لم يُرسل: أعد المعاينة وتأكد من التوكن')
            })}>
              <Send className="size-4" /> إرسال
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>آخر الحملات</CardTitle>
        </CardHeader>
        <CardContent>
          {history.rows.length ? (
            <ul className="divide-y rounded-lg border text-sm">
              {history.rows.map((h, i) => (
                <li key={i} className="flex flex-wrap items-center justify-between gap-2 p-2.5">
                  <span className="font-semibold">{h.audience}</span>
                  <span className="text-muted-foreground tabular-nums">
                    {h.recipients} مستلم{h.segments !== null ? ` · ${h.segments} رسالة` : ''} · {new Date(h.at).toLocaleString('fr-DZ', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Africa/Algiers' })}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">لم تُرسل أي حملة بعد.</p>
          )}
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
