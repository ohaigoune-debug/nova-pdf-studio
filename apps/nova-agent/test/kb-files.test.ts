import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { csvToText, extractText, fileTypeOf } from '../src/kb/extract.js'
import { createDb } from '../src/db/index.js'
import { addDocument, searchChunks } from '../src/kb/index.js'

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url))

describe('استخراج النص من الملفات', () => {
  it('الأنواع المقبولة', () => {
    expect(fileTypeOf('Guide.DOCX')).toBe('docx')
    expect(fileTypeOf('a.markdown')).toBe('md')
    expect(fileTypeOf('x.exe')).toBeNull()
  })
  it('PDF', async () => {
    const t = await extractText('policy.pdf', fx('policy.pdf'))
    expect(t).toContain('Refund policy')
    expect(t).toContain('48HR')
  })
  it('Word (DOCX) بالعربية', async () => {
    const t = await extractText('guide.docx', fx('guide.docx'))
    expect(t).toContain('لتفعيل الدورة بالكود')
  })
  it('CSV يصبح جملًا مفهومة', () => {
    expect(csvToText('السؤال,الجواب\n"متى البث؟","كل سبت، 20:00"\n')).toBe('السؤال: متى البث؟ — الجواب: كل سبت، 20:00')
  })
  it('ملف غير مدعوم أو كبير', async () => {
    await expect(extractText('a.exe', Buffer.from('x'))).rejects.toThrow('UNSUPPORTED_FILE')
    await expect(extractText('a.txt', Buffer.alloc(16 * 1024 * 1024))).rejects.toThrow('FILE_TOO_LARGE')
  })
  it('المستند المرفوع يصل إلى سياق المحرك عند سؤال مطابق', async () => {
    const db = await createDb('pglite://memory')
    await addDocument(db, { kind: 'file', title: 'دليل الاستعمال', body: await extractText('guide.docx', fx('guide.docx')), status: 'approved' }, 'owner')
    const hits = await searchChunks(db, 'كيفاش نفعل الدورة بالكود؟')
    expect(hits[0]?.title).toBe('دليل الاستعمال')
    await db.close()
  })
})
