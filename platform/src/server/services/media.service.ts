import { createHmac, timingSafeEqual } from 'node:crypto'
import { and, desc, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib'
import type { Db } from '@/server/db/connect'
import { content, contentTargets, files, mediaViews, profiles, users, userEmailText } from '@/server/db/schema'
import { reachableGroupIds } from '@/server/lib/course-access'
import type { Actor } from '@/server/lib/actor'
import { AppError, assertUuid } from '@/server/lib/errors'
import { writeAudit } from '@/server/lib/audit'
import { getBunnyCredentials, isBunnyVideoId, signedEmbedUrl } from '@/server/lib/bunny'
import { BUNNY_EMBED_TTL_SECONDS } from '@/lib/media-embed'
import { LEAK_REF_TAG, PUBLIC_FOOTNOTE_OWNER, formatLeakRef, leakFootnotesOf, leakMarkOf, type LeakMark } from '@/server/lib/leak-ref'
import { clearFootnoteSlots, drawFootnotes, readFootnoteSlots } from '@/server/lib/pdf-footnotes'
import { autoFootnoteLayout } from '@/server/lib/pdf-auto-footnotes'
import { addTimeline } from './timeline.service'
import { contentInScope, studentScope } from './student-scope.service'

/**
 * حماية الوسائط الخاصة (فيديو مرفوع / PDF):
 * 1) لا رابط مباشر للملف أبداً: الرابط موقّع بـ(الملف + المحتوى + هوية المشاهد + انتهاء) ولا يعمل إلا
 *    مع جلسة نفس المستخدم ⇒ نسخ الرابط إلى متصفح آخر لا يعمل.
 * 2) التحقق من الرؤية في كل طلب (عام / طلاب / أفواج / طلاب محددون / مساحة الأستاذ).
 * 3) PDF يُختم في الخادم باسم/بريد الطالب وتاريخ المشاهدة على كل صفحة (رادع لإعادة النشر).
 * 4) سجل مشاهدة بنبضات دورية + حدّ للأجهزة المتزامنة (عناوين IP مختلفة خلال 10 دقائق) لكشف مشاركة الحساب.
 * ما لا يمكن منعه تقنياً: تصوير الشاشة بهاتف آخر. الردع = الختم المائي الشخصي + السجل + إغلاق الحساب.
 */

export const MEDIA_URL_TTL_SECONDS = 4 * 3600
/**
 * نسخة إعدادات ختم PDF: تدخل في مفتاح كاش النسخ المختومة.
 * غيّرها عند أي تعديل في stampPdf (الخط، الموضع، اللون، طريقة الحفظ) كي لا تُخدَم نسخة قديمة.
 */
export const PDF_STAMP_VERSION = '4-auto-footnotes'
/** مع إعادة التحقق (PDF_PRIVATE_REVALIDATE) يثبت رابط PDF داخل نافذة ساعة كي يتعرّف عليه كاش المتصفح */
export const PDF_URL_STABLE_WINDOW_SECONDS = 3600

/**
 * قرار أمني للمالك، مُطفأ افتراضياً (السلوك الحالي: private, no-store).
 * عند التفعيل (PDF_PRIVATE_REVALIDATE=1): PDF المختوم يُرسل بـ private, no-cache + ETag، والمتصفح يسأل
 * الخادم في كل فتح (تحقق كامل من الصلاحية) فيجيب 304 بلا إعادة تنزيل. الثمن: النسخة المختومة تبقى في
 * كاش المتصفح الخاص على جهاز التلميذ.
 */
export function pdfPrivateRevalidateEnabled(): boolean {
  const v = (process.env.PDF_PRIVATE_REVALIDATE ?? '').trim().toLowerCase()
  return v === '1' || v === 'true' || v === 'on'
}
export const ANON_VIEWER = 'anon'
/**
 * قرار المالك (2026-10-28): جهاز واحد فقط يشاهد في كل الأحوال، ولا يُغيَّر من البيئة.
 * الجهاز يُعرَف بمفتاحه الثابت في المتصفح/التطبيق (لا بعنوان الشبكة)، فتغيّر الشبكة لا يحجبه،
 * وجهاز ثانٍ على الشبكة نفسها لا يمرّ.
 */
export const MAX_CONCURRENT_DEVICES = 1
/** جهاز توقّف عن النبض أكثر من دقيقتين يُعدّ مغلقًا (النبضة كل 15 ثانية أثناء المشاهدة) */
export const DEVICE_WINDOW_MS = 2 * 60_000
/** اسم حدث «أغلق الجلسات الأخرى» في سجل التدقيق (يُقرأ في «نشاط مشبوه») */
export const MEDIA_TAKEOVER_ACTION = 'media.takeover'
/** تقرير الأستاذ: أكثر من عنوانين مختلفين خلال 24 ساعة ⇒ اشتباه مشاركة (تغيّر شبكة الهاتف وحده طبيعي) */
export const SHARING_FLAG_IPS = 2

export function maxConcurrentDevices(): number {
  return MAX_CONCURRENT_DEVICES
}

function secret() {
  const s = process.env.SESSION_SECRET
  if (!s) throw new Error('SESSION_SECRET is not configured')
  return s
}

/** رابط بثّ موقّع بهوية المشاهد؛ يُستهلك من نفس الجلسة فقط */
export function signMediaUrl(fileId: string, contentId: string, viewerId: string, ttlSeconds = MEDIA_URL_TTL_SECONDS, now = Date.now()): string {
  const exp = Math.floor(now / 1000) + ttlSeconds
  const sig = createHmac('sha256', secret()).update(`media.${fileId}.${contentId}.${viewerId}.${exp}`).digest('base64url')
  return `/api/v1/media/${fileId}?c=${contentId}&exp=${exp}&sig=${sig}`
}

/**
 * رابط PDF: مطابق لـ signMediaUrl ما لم تُفعَّل إعادة التحقق؛ عندها يُقرَّب الانتهاء إلى رأس الساعة التالية
 * (صلاحية بين 4 و5 ساعات بدل 4 بالضبط) فيبقى الرابط نفسه خلال الساعة ويعمل ETag/304. الفيديو لا يمرّ من هنا.
 */
export function signPdfMediaUrl(fileId: string, contentId: string, viewerId: string, now = Date.now()): string {
  if (!pdfPrivateRevalidateEnabled()) return signMediaUrl(fileId, contentId, viewerId, MEDIA_URL_TTL_SECONDS, now)
  const w = PDF_URL_STABLE_WINDOW_SECONDS
  const exp = Math.ceil((Math.floor(now / 1000) + MEDIA_URL_TTL_SECONDS) / w) * w
  const sig = createHmac('sha256', secret()).update(`media.${fileId}.${contentId}.${viewerId}.${exp}`).digest('base64url')
  return `/api/v1/media/${fileId}?c=${contentId}&exp=${exp}&sig=${sig}`
}

export function verifyMediaSignature(fileId: string, contentId: string | null, viewerId: string, exp: string | null, sig: string | null, now = Date.now()): boolean {
  if (!contentId || !exp || !sig) return false
  const expNum = Number(exp)
  if (!Number.isFinite(expNum) || expNum < Math.floor(now / 1000)) return false
  const expected = createHmac('sha256', secret()).update(`media.${fileId}.${contentId}.${viewerId}.${expNum}`).digest('base64url')
  const a = Buffer.from(sig)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export interface MediaAccess {
  content: typeof content.$inferSelect
  file: typeof files.$inferSelect | null
  viewerId: string
  studentId: string | null
  /** سطور الختم المائي (لاتينية: البريد/المعرّف/التاريخ لأن pdf-lib لا يشكّل العربية) */
  watermark: string[]
  /** بصمة المشاهد (رمز النسخة + أرقام التهميش؛ null للزائر) — تُكتب في كل ملف PDF؛ انظر leak-ref.ts */
  leakMark: LeakMark | null
  displayName: string
}

/**
 * يتحقق أن الفاعل (أو الزائر) يحق له مشاهدة وسائط هذا المحتوى ويرجع الملف المرتبط.
 * الطالب: PUBLIC/STUDENTS_ONLY أو موجّه لأفواجه/له. الأستاذ ومساعده: مساحتهما. المشرف: الكل. الزائر: PUBLIC فقط.
 */
export async function resolveMediaAccess(db: Db, actor: Actor | null, contentId: string): Promise<MediaAccess> {
  assertUuid(contentId, 'CONTENT_NOT_FOUND')
  const [c] = await db.select().from(content).where(and(eq(content.id, contentId), isNull(content.deletedAt), isNotNull(content.publishedAt))).limit(1)
  if (!c) throw new AppError('CONTENT_NOT_FOUND')

  let allowed = false
  let studentId: string | null = null
  if (!actor) allowed = c.visibility === 'PUBLIC'
  else if (actor.role === 'SUPER_ADMIN') allowed = true
  else if (actor.role === 'TEACHER' || actor.role === 'ASSISTANT') allowed = c.visibility === 'PUBLIC' || (!!actor.workspaceId && c.workspaceId === actor.workspaceId)
  else if (actor.role === 'STUDENT' && actor.studentId) {
    studentId = actor.studentId
    // العام لمستوى التلميذ وشعبته فقط (أو مشترك/غير مصنّف) — نفس شرط فتح الدرس؛ ما خرج عنه يُقبل إن كان موجَّهًا له
    const open = c.visibility === 'PUBLIC' || c.visibility === 'STUDENTS_ONLY'
    const outOfScope = open && !contentInScope(await studentScope(db, studentId), c)
    if (open && !outOfScope) allowed = true
    else if (outOfScope || c.visibility === 'GROUP_ONLY' || c.visibility === 'SPECIFIC_STUDENTS') {
      const gids = await reachableGroupIds(db, studentId)
      const [t] = await db
        .select({ id: contentTargets.id })
        .from(contentTargets)
        .where(and(eq(contentTargets.contentId, c.id), or(gids.length ? inArray(contentTargets.groupId, gids) : sql`false`, eq(contentTargets.studentId, studentId))))
        .limit(1)
      allowed = !!t
      if (!allowed && outOfScope) throw new AppError('LESSON_OUT_OF_SCOPE')
    }
  } else allowed = c.visibility === 'PUBLIC'
  if (!allowed) throw new AppError('CONTENT_NOT_FOUND')

  let file: typeof files.$inferSelect | null = null
  if (c.fileId) {
    const [f] = await db.select().from(files).where(and(eq(files.id, c.fileId), isNull(files.deletedAt))).limit(1)
    file = f ?? null
  }
  const viewerId = actor?.userId ?? ANON_VIEWER
  const date = new Date().toISOString().slice(0, 10)
  const watermark = actor ? [actor.email || actor.fullName, `${date} · ${actor.userId.slice(0, 8)}`] : ['madrasa · public', date]
  return { content: c, file, viewerId, studentId, watermark, leakMark: actor ? leakMarkOf(actor.userId) : null, displayName: actor?.fullName ?? '' }
}

/**
 * ختم PDF في الخادم: نص مائل شبه شفاف في وسط كل صفحة + سطر صغير أسفلها.
 * يعمل على نسخة من الملف الأصلي؛ الأصل لا يُعدَّل. المسار يحفظ الناتج في كاش (pdf-stamp-cache) فلا يُعاد الختم في كل فتح.
 * الحفظ بتيارات الكائنات (object streams) يصغّر الناتج، وقارئ الصفحات (unpdf/pdf.js) يفتحه — مُختبر في tests/pdf-stamp-cache.test.ts.
 * أي تعديل هنا ⇒ غيّر PDF_STAMP_VERSION.
 */
export async function stampPdf(bytes: Buffer, lines: string[], mark?: LeakMark | null): Promise<Buffer> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })
  const font = await doc.embedFont(StandardFonts.HelveticaBold)
  const text = lines.join('   ')
  const pages = doc.getPages()
  // أرقام تهميش خاصة بصاحب النسخة: في أماكنها إن كان الدرس مجهّزًا (pdf-footnotes.ts)،
  // وإلا يختار الخادم أماكنها تلقائيًا بعد آخر كلمة في بعض الأسطر (pdf-auto-footnotes.ts)؛ لا تُجمع الأرقام في سطر أسفل الصفحة
  const slots = readFootnoteSlots(doc)
  const marked = new Set<number>()
  if (slots) {
    // الأرقام تبقى داخل النص فقط: نكتفي بأعلى موضع لكل رقم في كل صفحة (موضع النص) ونُسقط موضع «قائمة التهميشات» أسفلها
    const inText = [...slots].sort((a, b) => b.y - a.y).filter((s, i, all) => all.findIndex((o) => o.p === s.p && o.k === s.k) === i)
    await drawFootnotes(doc, inText, mark?.footnotes ?? leakFootnotesOf(PUBLIC_FOOTNOTE_OWNER))
    clearFootnoteSlots(doc)
    slots.forEach((s) => marked.add(s.p))
  } else if (mark) {
    const auto = await autoFootnoteLayout(bytes).catch(() => null)
    if (auto) {
      await drawFootnotes(doc, auto.markers, mark.footnotes)
      auto.markers.forEach((m) => marked.add(m.p))
    }
  }
  const plain = mark ? await doc.embedFont(StandardFonts.Helvetica) : null
  if (mark) {
    // الطبقة الخفية 1: وسم في بيانات الملف — يبقى ما دام الملف يُرسَل كما هو
    const kw = (doc.getKeywords() ?? '').split(/\s+/).filter((k) => k && !k.startsWith(`${LEAK_REF_TAG}:`))
    doc.setKeywords([...kw, `${LEAK_REF_TAG}:${mark.ref}`])
  }
  for (const [i, page] of pages.entries()) {
    const { width, height } = page.getSize()
    if (mark && plain) {
      const ref = formatLeakRef(mark.ref)
      if (!marked.has(i)) {
        // صفحة بلا أرقام تهميش (ممسوحة ضوئيًا أو مملوءة): «رمز النسخة» الظاهر، صغير ومعتم كرقم وثيقة
        const ink = rgb(0.24, 0.24, 0.27)
        page.drawText(`Ref. ${ref}`, { x: 16, y: height - 15, size: 7, font: plain, color: ink })
        page.drawText(`${ref} · ${i + 1}/${pages.length}`, { x: width - 9, y: height * 0.38, size: 6.5, font: plain, color: ink, rotate: degrees(90) })
      }
      // الطبقة الخفية 2: نص شفاف تقرؤه برامج استخراج النص ولا تراه العين
      page.drawText(`${LEAK_REF_TAG}:${mark.ref} © madrasadz.com — licensed copy, redistribution prohibited`, { x: 24, y: height * 0.62, size: 5, font: plain, color: rgb(1, 1, 1), opacity: 0 })
    }
    const size = Math.max(14, Math.min(28, width / 24))
    const textWidth = font.widthOfTextAtSize(text, size)
    page.drawText(text, {
      x: Math.max(24, (width - textWidth * 0.8) / 2),
      y: height / 2,
      size,
      font,
      color: rgb(0.55, 0.1, 0.1),
      opacity: 0.16,
      rotate: degrees(30)
    })
    page.drawText(text, { x: 18, y: 12, size: 8, font, color: rgb(0.35, 0.35, 0.35), opacity: 0.7 })
  }
  return Buffer.from(await doc.save({ useObjectStreams: true }))
}

export { BUNNY_EMBED_APP_TTL_SECONDS, BUNNY_EMBED_TTL_SECONDS } from '@/lib/media-embed'

export interface BunnyEmbed {
  url: string
  expires: number
  /** سطور العلامة المائية فوق الإطار: اسم التلميذ + آخر 4 أرقام الهاتف + التاريخ */
  watermark: string[]
  contentId: string
  title: string
}

/**
 * رابط تضمين Bunny موقّع — لا يُسلَّم إلا بعد أن تقرّ resolveMediaAccess الأحقية.
 * الزائر لا يحصل عليه إلا لمحتوى PUBLIC (وهذا ما تفعله resolveMediaAccess أصلاً).
 * العمر الافتراضي خمس دقائق (الموقع، والمشغّل يجدّده عبر النبضة)؛ تطبيق الآيفون يمرّر BUNNY_EMBED_APP_TTL_SECONDS.
 */
export async function bunnyEmbedForViewer(db: Db, actor: Actor | null, contentId: string, now = Date.now(), opts: { ttlSeconds?: number } = {}): Promise<BunnyEmbed> {
  const access = await resolveMediaAccess(db, actor, contentId)
  if (access.content.videoProvider !== 'BUNNY' || !isBunnyVideoId(access.content.bunnyVideoId)) throw new AppError('CONTENT_NOT_FOUND')
  const creds = await getBunnyCredentials(db)
  if (!creds) throw new AppError('BUNNY_NOT_CONFIGURED')
  const viewerLabel = actor ? actor.userId.slice(0, 8) : ANON_VIEWER
  const signed = signedEmbedUrl(creds, { videoId: access.content.bunnyVideoId, expiresInSeconds: opts.ttlSeconds ?? BUNNY_EMBED_TTL_SECONDS, viewerLabel, now })
  const date = new Date(now).toISOString().slice(0, 10)
  let phoneLast4: string | null = null
  if (actor) {
    const [p] = await db.select({ phone: profiles.phone }).from(profiles).where(eq(profiles.userId, actor.userId)).limit(1)
    phoneLast4 = p?.phone ? p.phone.replace(/\D/g, '').slice(-4) || null : null
  }
  const watermark = actor ? [actor.fullName || actor.email, [phoneLast4 ? `…${phoneLast4}` : actor.userId.slice(0, 8), date].join(' · ')] : ['madrasa · public', date]
  return { url: signed.url, expires: signed.expires, watermark, contentId: access.content.id, title: access.content.title }
}

export interface HeartbeatInput {
  contentId: string
  viewerKey: string
  position: number
  delta: number
  completed?: boolean
  ip?: string | null
  userAgent?: string | null
  now?: Date
  /** المشغّل يطلب رابط Bunny جديدًا (رابطه يقترب من الانتهاء، أو سيُعاد تركيب الإطار) */
  refreshEmbed?: boolean
  /** المشاهد يطلب إغلاق جلسات المشاهدة الأخرى لحسابه ومتابعة المشاهدة في هذا الجهاز */
  takeOver?: boolean
}

/** رابط Bunny جديد قصير العمر لمحتوى أُقرّت أحقيته مسبقًا؛ null إن لم يكن المحتوى من Bunny أو لم تُضبط الاعتمادات */
async function freshBunnyEmbed(db: Db, actor: Actor, c: { videoProvider: string | null; bunnyVideoId: string | null }, now: number): Promise<{ url: string; expires: number } | null> {
  if (c.videoProvider !== 'BUNNY' || !isBunnyVideoId(c.bunnyVideoId)) return null
  const creds = await getBunnyCredentials(db)
  if (!creds) return null
  return signedEmbedUrl(creds, { videoId: c.bunnyVideoId, expiresInSeconds: BUNNY_EMBED_TTL_SECONDS, viewerLabel: actor.userId.slice(0, 8), now })
}

/**
 * نبضة مشاهدة: تُنشئ/تحدّث سجل المشاهدة لهذا الجهاز، وترفض عند تجاوز عدد الأجهزة المتزامنة
 * (عناوين IP مختلفة لنفس الحساب خلال 10 دقائق) ⇒ إشارة مشاركة حساب.
 * مع refreshEmbed تُرجع رابط Bunny جديدًا، ولا يحصل عليه إلا جهاز اجتاز قاعدة «جهاز واحد» في النبضة نفسها.
 */
export async function recordMediaHeartbeat(db: Db, actor: Actor, input: HeartbeatInput) {
  const access = await resolveMediaAccess(db, actor, input.contentId)
  const now = input.now ?? new Date()
  const viewerKey = input.viewerKey.slice(0, 64)
  const ip = input.ip ?? null

  // «أغلق الجلسات الأخرى»: تُعدّ نبضات الأجهزة الأخرى منتهية فيمرّ هذا الجهاز، والجهاز الآخر يُحجب عند نبضته التالية
  if (input.takeOver) {
    const closed = await db
      .update(mediaViews)
      .set({ lastSeenAt: new Date(now.getTime() - DEVICE_WINDOW_MS - 1000) })
      .where(and(eq(mediaViews.userId, actor.userId), ne(mediaViews.viewerKey, viewerKey), gt(mediaViews.lastSeenAt, new Date(now.getTime() - DEVICE_WINDOW_MS))))
      .returning({ id: mediaViews.id })
    // طرد جهاز آخر فعلًا يُسجَّل (19 ديسمبر 2026): تكراره قرينة حساب مشترك في «نشاط مشبوه»
    if (closed.length) await writeAudit(db, { actorUserId: actor.userId, action: 'media.takeover', entityType: 'content', entityId: access.content.id, newValue: { closed: closed.length }, ip })
  }

  const recent = await db
    .select({ ip: mediaViews.ip, viewerKey: mediaViews.viewerKey })
    .from(mediaViews)
    .where(and(eq(mediaViews.userId, actor.userId), gt(mediaViews.lastSeenAt, new Date(now.getTime() - DEVICE_WINDOW_MS))))
  const otherDevices = new Set(recent.filter((r) => r.viewerKey !== viewerKey).map((r) => r.viewerKey))
  if (otherDevices.size >= maxConcurrentDevices()) throw new AppError('MEDIA_TOO_MANY_DEVICES')
  const fresh = input.refreshEmbed ? await freshBunnyEmbed(db, actor, access.content, now.getTime()) : null
  const embed = fresh ? { embed: fresh } : {}

  const delta = Math.max(0, Math.min(Math.floor(input.delta), 120))
  const position = Math.max(0, Math.floor(input.position))
  const [existing] = await db
    .select()
    .from(mediaViews)
    .where(and(eq(mediaViews.contentId, access.content.id), eq(mediaViews.userId, actor.userId), eq(mediaViews.viewerKey, viewerKey)))
    .limit(1)
  if (existing) {
    await db
      .update(mediaViews)
      .set({
        lastSeenAt: now,
        ip: ip ?? existing.ip,
        secondsWatched: existing.secondsWatched + delta,
        maxPosition: Math.max(existing.maxPosition, position),
        completed: existing.completed || !!input.completed
      })
      .where(eq(mediaViews.id, existing.id))
    return { viewId: existing.id, secondsWatched: existing.secondsWatched + delta, first: false, ...embed }
  }
  const [prior] = await db
    .select({ id: mediaViews.id })
    .from(mediaViews)
    .where(and(eq(mediaViews.contentId, access.content.id), eq(mediaViews.userId, actor.userId)))
    .limit(1)
  const [row] = await db
    .insert(mediaViews)
    .values({
      workspaceId: access.content.workspaceId,
      contentId: access.content.id,
      fileId: access.file?.id ?? null,
      userId: actor.userId,
      studentId: access.studentId,
      viewerKey,
      ip,
      userAgent: input.userAgent?.slice(0, 300) ?? null,
      startedAt: now,
      lastSeenAt: now,
      secondsWatched: delta,
      maxPosition: position,
      completed: !!input.completed
    })
    .returning({ id: mediaViews.id })
  if (!prior && access.studentId) {
    await addTimeline(db, {
      studentId: access.studentId,
      workspaceId: access.content.workspaceId,
      type: 'LESSON_VIEWED',
      title: `شاهد ${access.content.type === 'VIDEO' ? 'فيديو' : 'درس'}: ${access.content.title}`,
      meta: { contentId: access.content.id },
      occurredAt: now
    })
  }
  return { viewId: row?.id ?? '', secondsWatched: delta, first: !prior, ...embed }
}

export interface ContentViewRow {
  userId: string
  studentId: string | null
  fullName: string
  email: string
  sessions: number
  secondsWatched: number
  maxPosition: number
  completed: boolean
  distinctIps: number
  lastSeenAt: Date
  /** أكثر من جهازين مختلفين خلال 24 ساعة ⇒ اشتباه مشاركة الحساب */
  flagged: boolean
}

/** مشاهدات محتوى معيّن مجمّعة لكل طالب (للأستاذ داخل مساحته) */
export async function listContentViews(db: Db, actor: Actor, contentId: string): Promise<{ title: string; rows: ContentViewRow[] }> {
  if (actor.role !== 'TEACHER' && actor.role !== 'SUPER_ADMIN') throw new AppError('FORBIDDEN')
  assertUuid(contentId, 'CONTENT_NOT_FOUND')
  const [c] = await db.select({ id: content.id, title: content.title, workspaceId: content.workspaceId }).from(content).where(and(eq(content.id, contentId), isNull(content.deletedAt))).limit(1)
  if (!c || (actor.role === 'TEACHER' && c.workspaceId !== actor.workspaceId)) throw new AppError('CONTENT_NOT_FOUND')
  const dayAgo = new Date(Date.now() - 86_400_000)
  const rows = await db
    .select({
      userId: mediaViews.userId,
      studentId: mediaViews.studentId,
      fullName: profiles.fullName,
      email: userEmailText,
      sessions: sql<number>`count(*)::int`,
      secondsWatched: sql<number>`coalesce(sum(${mediaViews.secondsWatched}), 0)::int`,
      maxPosition: sql<number>`coalesce(max(${mediaViews.maxPosition}), 0)::int`,
      completed: sql<boolean>`bool_or(${mediaViews.completed})`,
      distinctIps: sql<number>`count(distinct ${mediaViews.ip})::int`,
      recentIps: sql<number>`count(distinct case when ${mediaViews.lastSeenAt} > ${dayAgo} then ${mediaViews.ip} end)::int`,
      lastSeenAt: sql<Date>`max(${mediaViews.lastSeenAt})`
    })
    .from(mediaViews)
    .innerJoin(users, eq(users.id, mediaViews.userId))
    .leftJoin(profiles, eq(profiles.userId, users.id))
    .where(eq(mediaViews.contentId, c.id))
    .groupBy(mediaViews.userId, mediaViews.studentId, profiles.fullName, users.email)
    .orderBy(desc(sql`max(${mediaViews.lastSeenAt})`))
  return {
    title: c.title,
    rows: rows.map((r) => ({
      userId: r.userId,
      studentId: r.studentId,
      fullName: r.fullName ?? r.email,
      email: r.email,
      sessions: r.sessions,
      secondsWatched: r.secondsWatched,
      maxPosition: r.maxPosition,
      completed: r.completed,
      distinctIps: r.distinctIps,
      lastSeenAt: new Date(r.lastSeenAt),
      flagged: r.recentIps > SHARING_FLAG_IPS
    }))
  }
}

/** عدد المشاهدين المتميّزين لكل محتوى في المساحة (لقائمة الأستاذ) */
export async function viewCountsForWorkspace(db: Db, actor: Actor): Promise<Record<string, number>> {
  if (!actor.workspaceId) return {}
  const rows = await db
    .select({ contentId: mediaViews.contentId, n: sql<number>`count(distinct ${mediaViews.userId})::int` })
    .from(mediaViews)
    .where(eq(mediaViews.workspaceId, actor.workspaceId))
    .groupBy(mediaViews.contentId)
  return Object.fromEntries(rows.map((r) => [r.contentId, r.n]))
}
