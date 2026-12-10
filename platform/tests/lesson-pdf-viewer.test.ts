/**
 * ملف PDF في دروس الدورات: بطاقة «فتح الملف في نافذة كاملة» و«تنزيل» (إن سُمح)، بلا iframe ولا رسم داخلي.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SecurePdfViewer } from '@/components/domain/secure-pdf-viewer'

const render = (allowDownload: boolean) =>
  renderToStaticMarkup(createElement(SecurePdfViewer, { src: '/api/v1/media/abc', contentId: 'c1', allowDownload, watermark: ['تلميذ تجريبي', '0661000000'], track: false }))

describe('lesson pdf viewer', () => {
  it('renders no iframe, object or embed for the pdf', () => {
    const html = render(false)
    expect(html).not.toMatch(/<iframe|<object|<embed/)
    // بطاقة بزرّ «فتح الملف في نافذة كاملة» بدل رسم الصفحات داخل المنصة (كانت تبقى بيضاء على الهاتف)
    expect(html).toContain('فتح الملف في نافذة كاملة')
    expect(html).toContain('target="_blank"')
    expect(html).not.toContain('جارٍ تحميل المعاينة')
  })

  it('keeps the viewer watermark overlay and the protection notice', () => {
    const html = render(false)
    expect(html).toContain('تلميذ تجريبي')
    expect(html).toContain('0661000000')
  })

  it('offers a download link only when the teacher allows it', () => {
    expect(render(false)).not.toContain('download=""')
    expect(render(true)).toContain('download=""')
  })

  it('lesson media still routes every pdf through this viewer', () => {
    const src = readFileSync(join(process.cwd(), 'src', 'components', 'domain', 'lesson-media.tsx'), 'utf8')
    expect(src).toContain('<SecurePdfViewer')
    expect(src).not.toMatch(/<iframe[^>]*pdf/i)
  })

  it('stamps every pdf on the server, even when the teacher allows download', () => {
    const src = readFileSync(join(process.cwd(), 'src', 'app', 'api', 'v1', 'media', '[fileId]', 'route.ts'), 'utf8')
    expect(src).toContain("if (file.mimeType === 'application/pdf') {")
    expect(src).not.toMatch(/application\/pdf'\s*&&\s*!access\.content\.allowDownload/)
  })

  it('shows the video before the pdf when a lesson has both', () => {
    const src = readFileSync(join(process.cwd(), 'src', 'components', 'domain', 'lesson-media.tsx'), 'utf8')
    const v = src.indexOf('data-lesson-part="video"')
    const f = src.indexOf('data-lesson-part="file"')
    expect(v).toBeGreaterThan(-1)
    expect(f).toBeGreaterThan(v)
    // لا يتجاوز عرض الشاشة على الهاتف
    expect(src).toContain('grid grid-cols-1 gap-4 lg:grid-cols-2')
    expect(src).toContain('data-lesson-part="video" className="min-w-0"')
  })

  it('each course door opens on its own page instead of scrolling to a long list', () => {
    const src = readFileSync(join(process.cwd(), 'src', 'app', 'student', 'courses', '[slug]', 'page.tsx'), 'utf8')
    expect(src).toContain('?door=${id}')
    expect(src).not.toContain('href: `#${id}`')
    const lesson = readFileSync(join(process.cwd(), 'src', 'app', 'student', 'lessons', '[slug]', 'page.tsx'), 'utf8')
    expect(lesson).toContain('COURSE_DOOR_IDS.find')
  })
})
