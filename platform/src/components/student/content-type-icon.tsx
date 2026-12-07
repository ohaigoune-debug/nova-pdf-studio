import { BookOpen, ClipboardList, FileText, Headphones, Image as ImageIcon, Link2, PlayCircle } from 'lucide-react'

/**
 * أيقونة نوع المحتوى في قوائم التلميذ: الدرس (والمقال) كتاب، والفيديو أيقونة فيديو،
 * والملف PDF ورقة — فلا يختلط الفيديو بالملف ولا الدرس بالفيديو.
 */
export function ContentTypeIcon({ type, className = 'size-4' }: { type: string; className?: string }) {
  switch (type) {
    case 'VIDEO':
      return <PlayCircle className={className} aria-hidden />
    case 'PDF':
      return <FileText className={className} aria-hidden />
    case 'AUDIO':
      return <Headphones className={className} aria-hidden />
    case 'IMAGE':
      return <ImageIcon className={className} aria-hidden />
    case 'LINK':
      return <Link2 className={className} aria-hidden />
    case 'EXERCISE':
      return <ClipboardList className={className} aria-hidden />
    default:
      return <BookOpen className={className} aria-hidden />
  }
}
