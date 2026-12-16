/**
 * عميل بوابة المنصة /api/v1/teacher/{tool} — كل طلب موقّع HMAC بمفتاح NOVA_TEACHER_SERVICE_KEY + nonce جديد.
 */
import { signRequest } from '../platform/hmac.js'

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

export class PlatformError extends Error {
  constructor(
    readonly code: string,
    readonly status: number
  ) {
    super(`platform ${status}: ${code}`)
  }
}

export interface PlatformComment {
  commentId: string
  body: string
  status: string
  hasReply: boolean
  hasImage?: boolean
  replyAuthor: 'TEACHER' | 'NOVA_TEACHER' | null
  createdAt: string
  studentRef: string
  studentLevel: string | null
  studentStream: string | null
  lesson: { contentId: string; slug: string; title: string; unit: string | null; subjectCode: string | null; subject: string | null; level: string | null; stream: string | null; course: { id: string; slug: string; title: string } | null }
}
export interface Cursor {
  at: string
  id: string
}

export interface PlatformClient {
  call<T = unknown>(tool: string, input?: unknown): Promise<T>
  listNewComments(after: Cursor | null, limit?: number): Promise<{ comments: PlatformComment[]; next: Cursor | null }>
  commentStates(ids: string[]): Promise<{ states: { commentId: string; exists: boolean; status: string | null; replyAuthor: string | null; reply: string | null }[] }>
  lessonContext(contentId: string): Promise<Record<string, unknown>>
  studentContext(commentId: string): Promise<{ studentRef: string; level: string | null; stream: string | null; questionsInThisLesson: number }>
  commentImage(commentId: string): Promise<{ mimeType: string; base64: string; sizeBytes: number }>
  publishReply(input: { commentId: string; reply: string; author: 'NOVA_TEACHER' | 'TEACHER'; approve: boolean }): Promise<{ commentId: string; status: string; notified: boolean; edited: boolean }>
  retractReply(commentId: string): Promise<{ retracted: boolean }>
  listScopes(): Promise<{ subjects: { code: string; nameAr: string }[]; courses: { id: string; slug: string; title: string }[] }>
}

export function platformClient(opts: { baseUrl: string; serviceKey: string; fetchImpl?: FetchLike; timeoutMs?: number }): PlatformClient {
  const base = opts.baseUrl.replace(/\/+$/, '')
  const f = (opts.fetchImpl ?? (fetch as unknown as FetchLike))
  async function call<T>(tool: string, input: unknown = {}): Promise<T> {
    if (!/^[a-z_]{3,60}$/.test(tool)) throw new PlatformError('UNKNOWN_TOOL', 400)
    if (!opts.serviceKey) throw new PlatformError('NO_SERVICE_KEY', 0)
    const path = `/api/v1/teacher/${tool}`
    const body = JSON.stringify({ input: input ?? {} })
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 15_000)
    try {
      const res = await f(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...signRequest(opts.serviceKey, 'POST', path, body) }, body, signal: ctl.signal })
      const j = (await res.json().catch(() => ({}))) as { ok?: boolean; data?: unknown; error?: string }
      if (!res.ok || !j.ok) throw new PlatformError(j.error ?? 'HTTP_ERROR', res.status)
      return j.data as T
    } catch (e) {
      if (e instanceof PlatformError) throw e
      throw new PlatformError((e as Error).name === 'AbortError' ? 'TIMEOUT' : 'NETWORK', 0)
    } finally {
      clearTimeout(t)
    }
  }
  return {
    call,
    listNewComments: (after, limit = 50) => call('list_new_comments', { ...(after ? { after } : {}), limit }),
    commentStates: (ids) => call('comment_states', { commentIds: ids }),
    lessonContext: (contentId) => call('lesson_context', { contentId }),
    studentContext: (commentId) => call('student_context', { commentId }),
    commentImage: (commentId) => call('comment_image', { commentId }),
    publishReply: (input) => call('publish_reply', input),
    retractReply: (commentId) => call('retract_reply', { commentId }),
    listScopes: () => call('list_scopes')
  }
}
