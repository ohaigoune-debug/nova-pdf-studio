# Nova Social

تطبيق آيفون شخصي لجدولة ونشر الصور والفيديوهات والريلز على صفحات فيسبوك وحسابات إنستغرام الاحترافية عبر Meta Graph API الرسمية.

```
آيفون (SwiftUI)  ──HTTPS + مفتاح──▶  خادمك (Node + SQLite)  ──Graph API──▶  فيسبوك / إنستغرام
                                       ▲ يجدول وينشر حتى والهاتف مغلق
                                       └─▶ إشعارات آبل (نجاح / فشل)
```

| المجلد | المحتوى |
|---|---|
| `server/` | الخادم الخلفي: الجدولة، النشر، تشفير الرموز، رفع الوسائط على أجزاء، الإشعارات، الاختبارات |
| `ios/` | تطبيق SwiftUI (iOS 17+) — مشروع XcodeGen |
| `.github/workflows/nova-social.yml` | اختبار الخادم + تجميع التطبيق + رفعه إلى TestFlight |

---

## 1) صلاحيات Meta (تم التحقق منها في ديسمبر 2026)

- **للاستعمال الشخصي لا تحتاج مراجعة Meta (App Review):** التطبيق في وضع التطوير يستطيع طلب أي صلاحية من أي شخص له دور في التطبيق (وأنت المسؤول).
- **فيسبوك:** `pages_show_list`، `pages_read_engagement`، `pages_manage_posts`، `publish_video` (للفيديو)، `business_management` (إن كانت الصفحات داخل Business Manager).
- **إنستغرام (عبر تسجيل الدخول بفيسبوك):** `instagram_basic`، `instagram_content_publish` + `pages_read_engagement`.
- الحساب يجب أن يكون **احترافيًا** (أعمال أو صانع محتوى) ومربوطًا بصفحة فيسبوك.
- إنستغرام يقبل **JPEG فقط** للصور، ويجلب الملف من **رابط عام** — لذلك يحوّل الخادم الصور تلقائيًا ويقدّمها برابط عشوائي مؤقت.
- كل فيديو يُنشر على إنستغرام عبر الواجهة يُنشر **ريلز**.
- الحد: **100 منشور عبر الواجهة كل 24 ساعة** لكل حساب إنستغرام.
- إن طلبت صفحتك **«تفويض نشر الصفحة» (PPA)** فأكمله من إعدادات الصفحة، وإلا يُرفض النشر على إنستغرام.
- رموز الصفحات المستخرجة من رمز مستخدم طويل الأمد **لا تنتهي صلاحيتها** — تنتهي فقط إن غيّرت كلمة السر أو سحبت الصلاحيات، وعندها يُعلمك التطبيق بـ«يحتاج إعادة ربط».

## 2) إنشاء تطبيق Meta (مرة واحدة، 10 دقائق)

1. [developers.facebook.com/apps](https://developers.facebook.com/apps) ← **Create app** ← الاسم: `Nova Social`.
2. حالات الاستعمال (Use cases): **Manage everything on your Page** و **Manage messaging & content on Instagram** (اختر *API setup with Facebook login*).
3. في كل حالة استعمال ← **Customize** ← أضف الصلاحيات المذكورة أعلاه.
4. **Facebook Login → Settings → Valid OAuth Redirect URIs:**
   `https://social.madrasadz.com/auth/meta/callback`
5. **App settings → Basic:** رابط سياسة الخصوصية `https://social.madrasadz.com/privacy`، وانسخ **App ID** و **App Secret**.
6. اترك التطبيق في وضع **Development** — لا تنشره.

> إن ظهر عند الربط خطأ «Invalid Scopes»: أنشئ *Configuration* في Facebook Login for Business بالصلاحيات نفسها وضع معرّفها في `META_CONFIG_ID`.

## 3) الخادم على Contabo (نفق Cloudflare — لا يلمس منصة مدرسة)

1. Cloudflare ← **Zero Trust → Networks → Tunnels → Create a tunnel** ← Cloudflared ← الاسم `nova-social` ← انسخ الرمز (النص الطويل بعد `--token`).
2. في النفق نفسه ← **Public hostname**: `social` . `madrasadz.com` ← Service: `HTTP` ← `nova-social:8787`.
3. على الخادم: الصق أمر التثبيت (يصلك بالبريد) بعد وضع القيم الثلاث. يعمل في الخلفية ويُكمل حتى لو انقطع الاتصال، ثم:
   `tail -f /opt/nova-social/install.log`
4. في آخر السجل يظهر **مفتاح الدخول** — الصقه في التطبيق مع العنوان `https://social.madrasadz.com`.

السكربت يعيد استعمال مفتاح إشعارات آبل الموجود في `/opt/madrasa/platform/.env` (قراءة فقط، نفس الفريق).

أوامر مفيدة:

```bash
cd /opt/nova-social && docker compose -p nova-social logs -f nova-social   # السجل
cd /opt/nova-social && docker compose -p nova-social --profile tunnel restart # إعادة التشغيل
cp /opt/nova-social/data/nova.db /root/nova-social-backup-$(date +%F).db     # نسخة احتياطية
```

## 4) التطبيق على TestFlight

1. أضف أسرار GitHub (نفس قيم NOVA Docs): `APPLE_TEAM_ID`، `ASC_KEY_ID`، `ASC_ISSUER_ID`، `ASC_KEY_P8`.
2. شغّل **Actions → Nova Social → Run workflow** — يسجّل `com.haigoune.novasocial` ويفعّل الإشعارات عليه.
3. أول مرة فقط: App Store Connect ← Apps ← **+ New App** ← iOS ← الاسم `Nova Social` (أو `Nova Social Planner` إن كان محجوزًا) ← Bundle ID `com.haigoune.novasocial` ← ثم أعد التشغيل.
4. بعد 10–30 دقيقة تظهر النسخة في TestFlight على آيفونك.

على جهاز ماك (اختياري): `brew install xcodegen && cd ios && DEVELOPMENT_TEAM=VN2768K4UH xcodegen generate && open NovaSocial.xcodeproj`

## 5) الاختبارات

```bash
cd server && npm ci && npm test   # 8 اختبارات تكامل مقابل محاكي Graph API
```
