/**
 * Webhooks Meta (Messenger + Instagram Messaging + تعليقات الصفحة/إنستغرام).
 * - التحقق من X-Hub-Signature-256 = HMAC-SHA256(app_secret, raw body) بمقارنة ثابتة الزمن.
 * - تفكيك الحمولة إلى أحداث موحّدة؛ كل حدث له مفتاح idempotency ثابت (mid / comment_id).
 * - رسائل «echo» (أرسلتها الصفحة): إن لم تكن من تطبيقنا فهي ردّ موظف ⇒ إيقاف الرد الآلي.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'

export function verifyMetaSignature(rawBody: Buffer | string, header: string | undefined | null, appSecret: string): boolean {
  if (!header || !appSecret) return false
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header.trim())
  if (!m) return false
  const expected = createHmac('sha256', appSecret).update(rawBody).digest()
  const given = Buffer.from(m[1]!, 'hex')
  return given.length === expected.length && timingSafeEqual(given, expected)
}

/** مصافحة الاشتراك GET ?hub.mode=subscribe&hub.verify_token=…&hub.challenge=… */
export function verifySubscription(q: Record<string, string | undefined>, verifyToken: string): string | null {
  if (q['hub.mode'] !== 'subscribe' || !verifyToken) return null
  const a = Buffer.from(q['hub.verify_token'] ?? '')
  const b = Buffer.from(verifyToken)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  return q['hub.challenge'] ?? null
}

export type Channel = 'facebook' | 'instagram'

export type InboundEvent =
  | {
      kind: 'message'
      channel: Channel
      idempotencyKey: string
      pageOrIgId: string
      senderId: string
      text: string | null
      attachments: { type: string; url: string | null }[]
      at: Date
    }
  | { kind: 'human_echo'; channel: Channel; idempotencyKey: string; pageOrIgId: string; userId: string; at: Date }
  | {
      kind: 'comment'
      channel: Channel
      idempotencyKey: string
      pageOrIgId: string
      commentId: string
      postId: string | null
      /** التعليق الأب إن كان هذا ردًّا على تعليق (لا على المنشور نفسه) */
      parentId?: string | null
      fromId: string | null
      /** الاسم الظاهر علنًا (اسم فيسبوك أو اسم المستخدم في إنستغرام) */
      fromName?: string | null
      text: string
      at: Date
    }

interface RawMessaging {
  sender?: { id?: string }
  recipient?: { id?: string }
  timestamp?: number
  message?: { mid?: string; text?: string; is_echo?: boolean; app_id?: number | string; attachments?: { type?: string; payload?: { url?: string } }[] }
}

/**
 * @param ourAppId  معرّف تطبيق Meta الخاص بنا: echo منه = ردّنا الآلي (يُتجاهل)، وغيره = موظف.
 */
export function parseWebhook(body: unknown, ourAppId: string): InboundEvent[] {
  const b = body as { object?: string; entry?: { id?: string; time?: number; messaging?: RawMessaging[]; changes?: { field?: string; value?: Record<string, unknown> }[] }[] }
  if (!b || (b.object !== 'page' && b.object !== 'instagram') || !Array.isArray(b.entry)) return []
  const channel: Channel = b.object === 'instagram' ? 'instagram' : 'facebook'
  const out: InboundEvent[] = []

  for (const e of b.entry) {
    const owner = String(e.id ?? '')
    for (const m of e.messaging ?? []) {
      const msg = m.message
      if (!msg?.mid) continue // قراءة/تسليم/postback بلا mid: غير معنيين هنا
      const at = new Date(m.timestamp ?? Date.now())
      if (msg.is_echo) {
        if (String(msg.app_id ?? '') === ourAppId) continue
        out.push({ kind: 'human_echo', channel, idempotencyKey: `${channel}:echo:${msg.mid}`, pageOrIgId: owner, userId: String(m.recipient?.id ?? ''), at })
        continue
      }
      out.push({
        kind: 'message',
        channel,
        idempotencyKey: `${channel}:msg:${msg.mid}`,
        pageOrIgId: owner,
        senderId: String(m.sender?.id ?? ''),
        text: typeof msg.text === 'string' ? msg.text : null,
        attachments: (msg.attachments ?? []).map((a) => ({ type: String(a.type ?? 'unknown'), url: a.payload?.url ?? null })),
        at
      })
    }
    for (const c of e.changes ?? []) {
      const v = c.value ?? {}
      const isFbComment = channel === 'facebook' && c.field === 'feed' && v.item === 'comment' && v.verb === 'add'
      const isIgComment = channel === 'instagram' && c.field === 'comments'
      if (!isFbComment && !isIgComment) continue
      const commentId = String(v.comment_id ?? v.id ?? '')
      if (!commentId) continue
      const from = v.from as { id?: string; name?: string; username?: string } | undefined
      if (from?.id && from.id === owner) continue // تعليق الصفحة نفسها
      const postId = (v.post_id as string) ?? ((v.media as { id?: string } | undefined)?.id ?? null)
      // فيسبوك يضع parent_id = معرّف المنشور للتعليق المباشر؛ الردّ على تعليق وحده له أب مختلف
      const rawParent = typeof v.parent_id === 'string' && v.parent_id ? v.parent_id : null
      const parentId = rawParent && rawParent !== postId ? rawParent : null
      out.push({
        kind: 'comment',
        channel,
        idempotencyKey: `${channel}:comment:${commentId}`,
        pageOrIgId: owner,
        commentId,
        postId,
        parentId,
        fromId: from?.id ?? null,
        fromName: (from?.name ?? from?.username ?? null) || null,
        text: String(v.message ?? v.text ?? ''),
        at: new Date(((v.created_time as number) ?? e.time ?? Date.now() / 1000) * 1000)
      })
    }
  }
  return out
}
