/**
 * استخراج النص من الملفات المرفوعة لقاعدة المعرفة: PDF، DOCX، TXT، Markdown، CSV.
 * الملف لا يُحفظ؛ النص وحده يُقسَّم إلى مقاطع. الحد 15 ميغا للملف.
 */
export const KB_FILE_TYPES = ['pdf', 'docx', 'txt', 'md', 'csv'] as const
export type KbFileType = (typeof KB_FILE_TYPES)[number]
export const MAX_KB_FILE_BYTES = 15 * 1024 * 1024

export function fileTypeOf(name: string): KbFileType | null {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  if (ext === 'markdown') return 'md'
  return (KB_FILE_TYPES as readonly string[]).includes(ext) ? (ext as KbFileType) : null
}

/** CSV: كل سطر يصبح «عمود: قيمة» ليُفهم كجملة، والسطر الأول عناوين */
export function csvToText(csv: string): string {
  const parse = (line: string) => {
    const out: string[] = []
    let cur = ''
    let q = false
    for (let i = 0; i < line.length; i++) {
      const c = line[i]!
      if (q) {
        if (c === '"' && line[i + 1] === '"') {
          cur += '"'
          i++
        } else if (c === '"') q = false
        else cur += c
      } else if (c === '"') q = true
      else if (c === ',' || c === ';' || c === '\t') {
        out.push(cur.trim())
        cur = ''
      } else cur += c
    }
    out.push(cur.trim())
    return out
  }
  const lines = csv.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim())
  if (lines.length < 2) return lines.join('\n')
  const head = parse(lines[0]!)
  return lines
    .slice(1)
    .map((l) => parse(l).map((v, i) => (v ? `${head[i] || `عمود ${i + 1}`}: ${v}` : '')).filter(Boolean).join(' — '))
    .join('\n\n')
}

export async function extractText(name: string, data: Buffer): Promise<string> {
  if (data.length > MAX_KB_FILE_BYTES) throw new Error('FILE_TOO_LARGE')
  const type = fileTypeOf(name)
  switch (type) {
    case 'txt':
    case 'md':
      return data.toString('utf8').replace(/^﻿/, '')
    case 'csv':
      return csvToText(data.toString('utf8'))
    case 'docx': {
      const mammoth = (await import('mammoth')).default
      return (await mammoth.extractRawText({ buffer: data })).value
    }
    case 'pdf': {
      const { extractText: pdfText, getDocumentProxy } = await import('unpdf')
      const doc = await getDocumentProxy(new Uint8Array(data))
      const { text } = await pdfText(doc, { mergePages: false })
      return (Array.isArray(text) ? text : [text]).join('\n\n')
    }
    default:
      throw new Error('UNSUPPORTED_FILE')
  }
}
