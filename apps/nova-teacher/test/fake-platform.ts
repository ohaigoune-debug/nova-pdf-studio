/** منصة مزيّفة في الذاكرة تحاكي عقد /api/v1/teacher كما تنفّذه المنصة الحقيقية (tests/teacher-gateway.test.ts هناك) */
import { randomUUID } from 'node:crypto'
import { PlatformError, type Cursor, type PlatformClient, type PlatformComment } from '../src/platform/client.js'

export interface FakeComment extends PlatformComment {
  reply: string | null
  deleted?: boolean
}

export function fakePlatform() {
  const comments: FakeComment[] = []
  const calls: { tool: string; input: any }[] = []
  let t = Date.parse('2026-12-15T08:00:00Z')
  const lessonA = { contentId: randomUUID(), slug: 'l-3', title: 'الحصة 3 — الصورة البيانية', unit: 'البلاغة', subjectCode: 'ARABIC', subject: 'اللغة العربية', level: 'السنة الثالثة ثانوي', stream: 'علوم تجريبية', course: { id: randomUUID(), slug: 'arabic', title: 'دورة اللغة العربية' } }
  const lessonB = { ...lessonA, contentId: randomUUID(), slug: 'math-1', title: 'الدوال الأسية', subjectCode: 'MATH', subject: 'الرياضيات', course: { id: randomUUID(), slug: 'math', title: 'دورة الرياضيات' } }
  function add(body: string, opts: { student?: string; lesson?: 'A' | 'B'; status?: string; image?: boolean } = {}) {
    t += 60_000
    const c: FakeComment = { commentId: randomUUID(), body, status: opts.status ?? 'PENDING', hasReply: false, hasImage: Boolean(opts.image), replyAuthor: null, reply: null, createdAt: new Date(t).toISOString(), studentRef: `st_${opts.student ?? 'amine'}`, studentLevel: 'السنة الثالثة ثانوي', studentStream: 'علوم تجريبية', lesson: opts.lesson === 'B' ? lessonB : lessonA }
    comments.push(c)
    return c
  }
  const find = (id: string) => {
    const c = comments.find((x) => x.commentId === id && !x.deleted)
    if (!c) throw new PlatformError('NOT_FOUND', 404)
    return c
  }
  const client: PlatformClient = {
    async call<T>(tool: string, input?: unknown) {
      calls.push({ tool, input })
      if (tool === 'ping') return { ok: true } as T
      throw new PlatformError('UNKNOWN_TOOL', 404)
    },
    async listNewComments(after: Cursor | null, limit = 50) {
      calls.push({ tool: 'list_new_comments', input: { after, limit } })
      const list = comments.filter((c) => !c.deleted && c.status !== 'REJECTED' && (!after || c.createdAt > after.at || (c.createdAt === after.at && c.commentId > after.id))).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, limit)
      const last = list.at(-1)
      return { comments: list.map((c) => ({ ...c })), next: last ? { at: last.createdAt, id: last.commentId } : after }
    },
    async commentStates(ids) {
      return { states: ids.map((id) => { const c = comments.find((x) => x.commentId === id); return !c || c.deleted ? { commentId: id, exists: false, status: null, replyAuthor: null, reply: null } : { commentId: id, exists: true, status: c.status, replyAuthor: c.replyAuthor, reply: c.reply } }) }
    },
    async lessonContext(contentId) {
      calls.push({ tool: 'lesson_context', input: { contentId } })
      return { contentId, title: lessonA.title, summary: 'التشبيه والاستعارة والكناية', recentComments: [] }
    },
    async studentContext(commentId) {
      const c = find(commentId)
      return { studentRef: c.studentRef, level: c.studentLevel, stream: c.studentStream, questionsInThisLesson: comments.filter((x) => x.studentRef === c.studentRef && x.lesson.contentId === c.lesson.contentId).length }
    },
    async commentImage(commentId) {
      const c = find(commentId)
      if (!c.hasImage) throw new PlatformError('NOT_FOUND', 404)
      return { mimeType: 'image/jpeg', base64: Buffer.from('fake-jpeg-bytes').toString('base64'), sizeBytes: 15 }
    },
    async publishReply(input) {
      calls.push({ tool: 'publish_reply', input })
      const c = find(input.commentId)
      if (c.status === 'REJECTED') throw new PlatformError('VALIDATION', 400)
      if (input.author === 'NOVA_TEACHER' && c.replyAuthor === 'TEACHER') throw new PlatformError('COMMENT_HUMAN_REPLIED', 409)
      const first = c.reply === null
      c.reply = input.reply
      c.replyAuthor = input.author
      c.hasReply = true
      if (input.approve && c.status === 'PENDING') c.status = 'APPROVED'
      return { commentId: c.commentId, status: c.status, notified: first, edited: !first }
    },
    async retractReply(commentId) {
      calls.push({ tool: 'retract_reply', input: { commentId } })
      const c = find(commentId)
      if (c.replyAuthor !== 'NOVA_TEACHER') return { retracted: false }
      c.reply = null
      c.replyAuthor = null
      c.hasReply = false
      return { retracted: true }
    },
    async listScopes() {
      return { subjects: [{ code: 'ARABIC', nameAr: 'اللغة العربية' }, { code: 'MATH', nameAr: 'الرياضيات' }], courses: [lessonA.course, lessonB.course] }
    }
  }
  /** الأستاذ يردّ بنفسه من لوحة المنصة */
  const teacherReplies = (id: string, text: string) => {
    const c = find(id)
    c.reply = text
    c.replyAuthor = 'TEACHER'
    c.hasReply = true
    c.status = 'APPROVED'
  }
  return { client, comments, calls, add, teacherReplies, lessonA, lessonB }
}
