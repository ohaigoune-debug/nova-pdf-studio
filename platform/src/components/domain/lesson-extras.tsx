'use client'

import { Check, ClipboardCheck, ImagePlus, MessageSquare, Sparkles, X } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useRef, useState, useTransition } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input, Select, Textarea } from '@/components/ui/input'
import { toast } from '@/components/ui/toast'
import { formatDateTime } from '@/lib/utils'
import { addLessonCommentAction, moderateLessonCommentAction, setLessonQuizAction } from '@/server/actions/lesson-extras.actions'

/** زر اختبار QCM تحت فيديو الحصة */
export function LessonQuizButton({ quiz }: { quiz: { id: string; title: string; questions: number } }) {
  return (
    <Link href={`/student/quizzes/${quiz.id}`} className="flex items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 p-4 transition-colors hover:bg-primary/10">
      <ClipboardCheck className="size-7 shrink-0 text-primary" />
      <span className="min-w-0">
        <span className="block font-bold">اختبر فهمك — QCM</span>
        <span className="block text-xs text-muted-foreground">
          {quiz.title}
          {quiz.questions ? ` · ${quiz.questions} سؤالاً` : ''}
        </span>
      </span>
    </Link>
  )
}

interface CommentView {
  id: string
  body: string
  status: string
  reply: string | null
  replyAuthor?: string | null
  imageUrl?: string | null
  authorName: string
  mine: boolean
  createdAt: string
}

/** تصغير الصورة في المتصفح قبل الرفع (أقصى ضلع 1600px، JPEG): صورة هاتف 5 ميغا تصير نحو 300 كيلو */
async function shrinkImage(file: File, maxSide = 1600): Promise<Blob> {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image()
      i.onload = () => resolve(i)
      i.onerror = () => reject(new Error('bad image'))
      i.src = url
    })
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return file
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b ?? file), 'image/jpeg', 0.82))
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** صورة التعليق: مصغّرة، وتُفتح كاملة بالنقر */
export function CommentImage({ url }: { url: string }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="mt-2 block w-fit">
      {/* eslint-disable-next-line @next/next/no-img-element -- رابط موقّع خاص قصير العمر، لا يمرّ بمحسّن الصور */}
      <img src={url} alt="صورة مرفقة بالتعليق" className="max-h-56 max-w-full rounded-md border object-contain" loading="lazy" />
    </a>
  )
}

/** ردّ تحت التعليق: «الأستاذ الذكي — NOVA Teacher» بإطار أزرق وأيقونة، مميَّز عن ردّ الأستاذ البشري */
export function CommentReply({ reply, author }: { reply: string; author?: string | null }) {
  if (author === 'NOVA_TEACHER')
    return (
      <div className="mt-2 rounded-md border border-[#1C50F9]/30 bg-[#1C50F9]/5 p-2 text-xs" data-reply-author="NOVA_TEACHER">
        <p className="mb-1 flex items-center gap-1 font-bold text-[#1C50F9]">
          <Sparkles className="size-3.5" aria-hidden /> الأستاذ الذكي — NOVA Teacher
        </p>
        <p className="whitespace-pre-wrap leading-relaxed">{reply}</p>
        <p className="mt-1 text-[10px] text-muted-foreground">إجابة آلية مبنية على مادة الأستاذ المعتمدة؛ إن بقي إشكال فاكتب تعليقًا جديدًا.</p>
      </div>
    )
  return (
    <p className="mt-2 whitespace-pre-wrap rounded-md bg-primary/5 p-2 text-xs" data-reply-author="TEACHER">
      <span className="font-bold">ردّ الأستاذ:</span> {reply}
    </p>
  )
}

/** تعليقات الحصة: الموافَق عليها للجميع، وتعليقات التلميذ نفسه بحالتها. الجديد ينتظر موافقة الأستاذ. */
export function LessonComments({ slug, comments }: { slug: string; comments: CommentView[] }) {
  const router = useRouter()
  const [body, setBody] = useState('')
  const [image, setImage] = useState<Blob | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [pending, start] = useTransition()
  const pick = async (f: File | undefined) => {
    if (!f) return
    if (!f.type.startsWith('image/')) return toast('error', 'اختر صورة (JPG أو PNG)')
    try {
      const small = await shrinkImage(f)
      if (small.size > 6 * 1024 * 1024) return toast('error', 'الصورة كبيرة جدًا')
      if (preview) URL.revokeObjectURL(preview)
      setImage(small)
      setPreview(URL.createObjectURL(small))
    } catch {
      toast('error', 'تعذّرت قراءة الصورة')
    }
  }
  const clearImage = () => {
    if (preview) URL.revokeObjectURL(preview)
    setImage(null)
    setPreview(null)
    if (fileRef.current) fileRef.current.value = ''
  }
  const send = () =>
    start(async () => {
      const fd = new FormData()
      fd.set('slug', slug)
      fd.set('body', body)
      if (image) fd.set('image', image, 'comment.jpg')
      const r = await addLessonCommentAction(fd)
      if (!r.ok) return toast('error', r.error.message)
      setBody('')
      clearImage()
      toast('success', 'أُرسل تعليقك؛ يظهر بعد موافقة الأستاذ')
      router.refresh()
    })
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <MessageSquare className="size-5 text-primary" /> التعليقات
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={3} maxLength={1000} placeholder="سؤالك أو ملاحظتك عن هذه الحصة… يمكنك إرفاق صورة (يظهر بعد موافقة الأستاذ)" dir="auto" />
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => void pick(e.target.files?.[0])} />
          {preview ? (
            <div className="relative w-fit">
              {/* eslint-disable-next-line @next/next/no-img-element -- معاينة محلية (blob) */}
              <img src={preview} alt="معاينة الصورة" className="max-h-40 rounded-md border" />
              <button type="button" onClick={clearImage} className="absolute -left-2 -top-2 rounded-full bg-destructive p-1 text-white" aria-label="إزالة الصورة">
                <X className="size-3.5" />
              </button>
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={send} loading={pending} disabled={body.trim().length < 2 && !image}>
              إرسال
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => fileRef.current?.click()} disabled={pending}>
              <ImagePlus className="size-4" /> {image ? 'تغيير الصورة' : 'إرفاق صورة'}
            </Button>
          </div>
        </div>
        {comments.length === 0 ? (
          <p className="text-sm text-muted-foreground">لا تعليقات بعد.</p>
        ) : (
          <ul className="space-y-3">
            {comments.map((c) => (
              <li key={c.id} className="rounded-lg border p-3 text-sm">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">{c.authorName}</span>
                  <span className="flex items-center gap-2 text-[11px] text-muted-foreground">
                    {c.mine && c.status === 'PENDING' ? <Badge variant="warning">بانتظار الموافقة</Badge> : null}
                    {c.mine && c.status === 'REJECTED' ? <Badge variant="muted">لم يُنشر</Badge> : null}
                    {formatDateTime(new Date(c.createdAt))}
                  </span>
                </div>
                <p className="whitespace-pre-wrap">{c.body}</p>
                {c.imageUrl ? <CommentImage url={c.imageUrl} /> : null}
                {c.reply ? <CommentReply reply={c.reply} author={c.replyAuthor} /> : null}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

/** طابور موافقة الأستاذ على التعليقات */
export function CommentModeration({ items }: { items: { id: string; body: string; reply?: string | null; replyAuthor?: string | null; imageUrl?: string | null; authorName: string; contentTitle: string; contentSlug: string; createdAt: string }[] }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [replies, setReplies] = useState<Record<string, string>>({})
  const act = (id: string, decision: 'APPROVED' | 'REJECTED') =>
    start(async () => {
      const r = await moderateLessonCommentAction(id, decision, replies[id] ?? null)
      if (!r.ok) return toast('error', r.error.message)
      toast('success', decision === 'APPROVED' ? 'نُشر التعليق' : 'رُفض التعليق')
      router.refresh()
    })
  if (items.length === 0) return <p className="text-sm text-muted-foreground">لا تعليقات تنتظر موافقتك.</p>
  return (
    <ul className="space-y-3">
      {items.map((c) => (
        <li key={c.id} className="space-y-2 rounded-lg border p-3 text-sm">
          <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
            <span>
              <span className="font-semibold text-foreground">{c.authorName}</span> على «{c.contentTitle}»
            </span>
            <span>{formatDateTime(new Date(c.createdAt))}</span>
          </div>
          <p className="whitespace-pre-wrap">{c.body}</p>
          {c.imageUrl ? <CommentImage url={c.imageUrl} /> : null}
          {c.reply ? <CommentReply reply={c.reply} author={c.replyAuthor} /> : null}
          <Input value={replies[c.id] ?? ''} onChange={(e) => setReplies((s) => ({ ...s, [c.id]: e.target.value }))} placeholder={c.replyAuthor === 'NOVA_TEACHER' ? 'اترك فارغًا للإبقاء على ردّ الأستاذ الذكي، أو اكتب ردّك ليحلّ محلّه' : 'ردّ (اختياري) يظهر تحت التعليق'} dir="auto" />
          <div className="flex gap-2">
            <Button size="sm" loading={pending} onClick={() => act(c.id, 'APPROVED')}>
              <Check className="size-4" /> نشر
            </Button>
            <Button size="sm" variant="ghost" loading={pending} onClick={() => act(c.id, 'REJECTED')}>
              <X className="size-4 text-destructive" /> رفض
            </Button>
          </div>
        </li>
      ))}
    </ul>
  )
}

/** في صفحة تعديل الدرس: اختيار اختبار QCM للحصة */
export function LessonQuizPicker({ contentId, quizzes, current }: { contentId: string; quizzes: { id: string; title: string }[]; current: string | null }) {
  const router = useRouter()
  const [value, setValue] = useState(current ?? '')
  const [pending, start] = useTransition()
  const save = () =>
    start(async () => {
      const r = await setLessonQuizAction(contentId, value || null)
      if (!r.ok) return toast('error', r.error.message)
      toast('success', value ? 'رُبط الاختبار بالحصة' : 'فُكّ الربط')
      router.refresh()
    })
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
      <Select value={value} onChange={(e) => setValue(e.target.value)} className="flex-1">
        <option value="">— بلا اختبار —</option>
        {quizzes.map((q) => (
          <option key={q.id} value={q.id}>
            {q.title}
          </option>
        ))}
      </Select>
      <Button type="button" onClick={save} loading={pending}>
        حفظ
      </Button>
    </div>
  )
}
