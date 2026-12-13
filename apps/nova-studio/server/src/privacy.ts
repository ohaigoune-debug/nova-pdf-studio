/** Privacy policy served at /privacy — describes what the app and this server actually do. */
export function privacyPage(contact = process.env.SUPPORT_EMAIL ?? "") {
  const mail = contact ? `<a href="mailto:${contact}">${contact}</a>` : "صاحب التطبيق";
  const mailEn = contact ? `<a href="mailto:${contact}">${contact}</a>` : "the app owner";
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Nova Studio — سياسة الخصوصية / Privacy Policy</title>
<style>body{max-width:760px;margin:auto;padding:24px;background:#0B0B14;color:#F8FAFC;font-family:"IBM Plex Sans Arabic",system-ui,sans-serif;line-height:1.9}
h1,h2{color:#A78BFA}a{color:#A78BFA}section{background:#191827;border-radius:16px;padding:8px 22px;margin:18px 0}.en{direction:ltr;text-align:left}</style></head><body>
<h1>سياسة الخصوصية — Nova Studio</h1>
<p>آخر تحديث: 13 ديسمبر 2026</p>
<section>
<h2>ما الذي يجمعه التطبيق</h2>
<ul>
<li><b>الكاميرا والميكروفون:</b> يُستعملان فقط عندما تبدأ التسجيل بنفسك، لتسجيل الصوت والفيديو. تُحفظ التسجيلات أولًا على جهازك.</li>
<li><b>التعرّف على الكلام (اختياري):</b> عند تفعيل «التمرير الذكي» يستعمل التطبيق خدمة التعرّف على الكلام من Apple لمتابعة الكلمات المقروءة. قد تعالج Apple الصوت على خوادمها إن لم تتوفر المعالجة على الجهاز للغة العربية. لا يحفظ التطبيق هذا النص.</li>
<li><b>السكريبتات والمشاريع:</b> النصوص التي تكتبها أو تصلك من Claude.</li>
</ul>
<h2>أين تذهب البيانات</h2>
<p>عند ربط التطبيق بخادمك، تُرفع السكريبتات والتسجيلات المعتمدة إلى <b>خادم Nova Studio الخاص بصاحب التطبيق</b> فقط، عبر اتصال مشفّر (HTTPS). يصل Claude إلى هذه البيانات فقط بعد أن يوافق المالك بكلمة مروره، ويكون ذلك عبر روابط تحميل مؤقتة وموقّعة.</p>
<p>لا يحتوي التطبيق على إعلانات ولا أدوات تتبّع ولا تحليلات من أطراف ثالثة. لا تُباع البيانات ولا تُشارَك لأغراض تسويقية.</p>
<h2>الحذف</h2>
<p>يمكنك حذف أي سكريبت أو تسجيل من التطبيق، أو حذف بيانات الخادم بالكامل. للاستفسار: ${mail}.</p>
</section>
<section class="en" dir="ltr">
<h2>Privacy Policy (English)</h2>
<p><b>Camera &amp; microphone</b> are used only while you record. Recordings are stored on your device first.
<b>Speech recognition</b> (optional "Smart Scroll") uses Apple's Speech framework to follow your reading; Apple may process audio on its servers when on-device recognition is not available for Arabic. The text is not stored.</p>
<p>When you connect the app to your server, scripts and approved recordings are uploaded over HTTPS to <b>the owner's private Nova Studio server</b> only. Claude can access them only after the owner approves the connection with a password, through temporary signed links.</p>
<p>No ads, no third-party analytics or tracking, no sale or sharing of data. You can delete scripts and recordings in the app or on the server. Contact: ${mailEn}.</p>
</section></body></html>`;
}
