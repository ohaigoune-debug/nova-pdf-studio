'use client'

import { ShieldCheck, Smartphone } from 'lucide-react'
import { useEffect, useRef, useState, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { requestOtpAction } from '@/server/actions/otp.actions'

/**
 * رمز تأكيد الطلب بعد الضغط على «تأكيد الطلب» (قرار المالك، 12 ديسمبر 2026): لا خانة رمز في النموذج؛
 * يُرسل الرمز تلقائيًّا لحظة الضغط، وتظهر هذه النافذة: «أدخل الرمز الذي وصلك» ثم يُرسل الطلب.
 */
export function OrderOtpDialog({ open, phone, onClose, onConfirm, pending, error }: { open: boolean; phone: string; onClose: () => void; onConfirm: (code: string) => void; pending: boolean; error: string | null }) {
  const [code, setCode] = useState('')
  const [cooldown, setCooldown] = useState(0)
  const [sendError, setSendError] = useState<string | null>(null)
  const [sending, start] = useTransition()
  const sentFor = useRef<string | null>(null)

  const send = () => {
    setSendError(null)
    start(async () => {
      const r = await requestOtpAction({ phone, purpose: 'ORDER' })
      if (!r.ok) {
        if (r.error.code === 'RATE_LIMITED') setCooldown(60)
        setSendError(r.error.message)
        return
      }
      setCode('')
      setCooldown(r.data.cooldown)
    })
  }

  // يُرسل مرة واحدة عند فتح النافذة لهذا الرقم (إعادة الفتح خلال دقائق لا تُرسل رسالة ثانية؛ زر «إعادة الإرسال» موجود)
  useEffect(() => {
    if (!open || sentFor.current === phone) return
    sentFor.current = phone
    send()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, phone])

  useEffect(() => {
    if (cooldown <= 0) return
    const id = window.setTimeout(() => setCooldown((c) => c - 1), 1000)
    return () => window.clearTimeout(id)
  }, [cooldown])

  const ok = code.length >= 4
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent className="max-w-sm" data-order-otp>
        <DialogTitle className="flex items-center gap-2 text-xl">
          <Smartphone className="size-6 text-primary" /> أدخل الرمز الذي وصلك
        </DialogTitle>
        <DialogDescription>
          أرسلنا رسالة فيها رمز إلى <span dir="ltr" className="font-semibold text-foreground">{phone}</span>
        </DialogDescription>
        <Input
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && ok && !pending) onConfirm(code)
          }}
          dir="ltr"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          maxLength={6}
          placeholder="• • • •"
          aria-label="رمز التأكيد"
          className="h-14 text-center font-mono text-2xl tracking-[0.5em]"
        />
        {error || sendError ? <p className="text-sm text-destructive">{error ?? sendError}</p> : <p className="text-xs text-muted-foreground">قد تتأخر الرسالة قليلًا. الرمز صالح 5 دقائق.</p>}
        <Button size="lg" className="w-full" onClick={() => onConfirm(code)} loading={pending} disabled={!ok || pending}>
          <ShieldCheck className="size-5" /> تأكيد الطلب
        </Button>
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <Button type="button" variant="ghost" size="sm" onClick={send} disabled={sending || cooldown > 0}>
            {cooldown > 0 ? `إعادة الإرسال بعد ${cooldown} ث` : 'لم يصلني الرمز — أعد الإرسال'}
          </Button>
          <Button type="button" variant="link" size="sm" onClick={onClose}>
            تغيير الرقم
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
