import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { EXEC_APK_FILENAME, apkInfo, apkPath } from '@/server/lib/android-apk'

export const dynamic = 'force-dynamic'

/**
 * تحميل تطبيق المدير التنفيذي (أندرويد) — 404 ما دام لم يُبنَ بعد.
 * التطبيق غلاف لصفحات /exec، والدخول فيه بحساب المدير التنفيذي؛ الملف نفسه لا يكشف شيئًا.
 */
export async function GET() {
  const info = await apkInfo(EXEC_APK_FILENAME)
  if (!info) return new Response('Not Found', { status: 404 })
  const body = Readable.toWeb(createReadStream(apkPath(EXEC_APK_FILENAME))) as ReadableStream
  return new Response(body, {
    headers: {
      'content-type': 'application/vnd.android.package-archive',
      'content-length': String(info.size),
      'content-disposition': `attachment; filename="${EXEC_APK_FILENAME}"`,
      'cache-control': 'no-cache',
      'last-modified': info.updatedAt.toUTCString()
    }
  })
}
