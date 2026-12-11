/**
 * متصفحات WebKit (كل متصفحات iOS/iPadOS، وSafari على ماك): Bunny MediaCage يعمل بـ Widevine فقط،
 * فلا حماية DRM هنا ويُسجَّل الفيديو بتسجيل الشاشة (بينما يمنعه تطبيق الآيفون).
 * هذا ردع لا حاجز مطلق: يمكن تزوير هوية المتصفح، ولذلك يُطبَّق في الخادم عند إصدار الرابط لا في الواجهة.
 */
export function isWebKitOnlyBrowser(userAgent: string | null | undefined): boolean {
  const ua = userAgent ?? ''
  // كل متصفحات الآيفون والآيباد (Chrome/Firefox/Edge فيها مبنية على WebKit)، وآيباد الحديث يعلن نفسه ماكًا فتغطيه قاعدة Safari التالية
  if (/iPhone|iPad|iPod/i.test(ua)) return true
  // Safari على ماك: «Safari/» مع «Version/» وبلا أثر لمتصفحات Chromium أو Firefox (التي تدعم Widevine)
  if (/Macintosh/i.test(ua) && /Version\/[\d.]+.*Safari\//i.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|Edg|OPR|Firefox|Android/i.test(ua)) return true
  return false
}
