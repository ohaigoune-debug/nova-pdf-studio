# NOVA Teacher — دليل النشر

> **لم يُنشر شيء بعد.** كل خطوة تمسّ المنصة تتم بموافقتك وتنفيذك كالعادة. لا تغيير في `/opt/madrasa/platform` ولا في `/opt/nova-agent`.

## البنية على Contabo

```
/opt/nova-teacher/            ← مجلد مستقل (مثل /opt/nova-agent)
  apps/nova-teacher/          ← من فرع GitHub «nova-teacher»
    docker-compose.yml        ← nova-teacher (لوحة + MCP + مزامنة) · nova-teacher-db (postgres16) · cloudflared
    .env                      ← من .env.example (أذونات 600)
```

حدود الموارد: نواة واحدة و512 ميغا للخدمة، ومثلها للقاعدة. لا منفذ منشور: نفق Cloudflare فقط.

## الخطوات

### 1) المنصة — بوابة NOVA Teacher (فرع `nova-teacher-gateway`)
- الدمج في `work` **بموافقتك**. يضيف الترحيل `0067_nova_teacher` (عمودان جديدان في `lesson_comments` + فهرس؛ إضافة فقط، يُطبَّق تلقائيًا عند الإقلاع لأن `AUTO_MIGRATE=1`).
- أضف إلى `.env` المنصة: `NOVA_TEACHER_SERVICE_KEY=<مفتاح جديد>` (غير مفتاح Nova Agent)، ثم انشر بالأمر المعتاد.
- دون المفتاح تبقى البوابة مطفأة (503) ولا يتغير شيء في المنصة؛ وتمييز رد «الأستاذ الذكي» في صفحة الدرس يعمل بعد الدمج مباشرة.

### 2) Cloudflare
Zero Trust ← Tunnels ← نفق جديد `nova-teacher` ← Public hostname: `teacher.madrasadz.com` → `http://nova-teacher:8791`. انسخ رمز النفق.

### 3) التثبيت على الخادم — أمر واحد يعمل في الخلفية ويصمد أمام انقطاع الاتصال

انسخ الكتلة كاملة كما هي (تولّد المفتاح وكلمة سر القاعدة، وتطلب منك فقط كلمة سر المالك ورمز النفق):

```bash
read -rsp "كلمة سر المالك (لوحة NOVA Teacher وربط Claude): " NT_PASS; echo; read -rsp "رمز نفق Cloudflare nova-teacher: " NT_TUNNEL; echo
NT_KEY=$(openssl rand -hex 32); NT_DB=$(openssl rand -hex 16)
mkdir -p /opt/nova-teacher && cd /opt/nova-teacher && \
( [ -d .git ] || git clone --branch nova-teacher --depth 1 https://github.com/ohaigoune-debug/nova-pdf-studio.git . ) && \
cd apps/nova-teacher && cp -n .env.example .env && chmod 600 .env && \
sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$NT_DB|; s|^PLATFORM_SERVICE_KEY=.*|PLATFORM_SERVICE_KEY=$NT_KEY|; s|^ADMIN_PASSWORD=.*|ADMIN_PASSWORD=$NT_PASS|; s|^CLOUDFLARE_TUNNEL_TOKEN=.*|CLOUDFLARE_TUNNEL_TOKEN=$NT_TUNNEL|" .env && \
echo "ضع هذا السطر في .env المنصة: NOVA_TEACHER_SERVICE_KEY=$NT_KEY" | tee /opt/nova-teacher/PLATFORM_KEY.txt && chmod 600 /opt/nova-teacher/PLATFORM_KEY.txt && \
nohup setsid docker compose -p nova-teacher up -d --build > /opt/nova-teacher/install.log 2>&1 &
```

المفتاح محفوظ في `/opt/nova-teacher/PLATFORM_KEY.txt` لتضعه في `.env` المنصة (الخطوة 1). المتابعة: `tail -f /opt/nova-teacher/install.log`.

### 4) التحقق
- `curl https://teacher.madrasadz.com/health` ⇒ `{"ok":true,"db":true,…,"platform":{"ok":true}}`
- افتح `https://teacher.madrasadz.com/admin` ⇒ الرئيسية ⇒ «منصة مدرسة: متصلة».

### 5) موصل Claude
Claude ← الإعدادات ← الموصلات ← إضافة موصل مخصص: `https://teacher.madrasadz.com/mcp` ⇒ صفحة زرقاء تطلب كلمة سر المالك ⇒ «سماح».

### 6) المهمة المجدولة
انظر `SCHEDULED_TASK.md`.

## التحديث لاحقًا
```bash
cd /opt/nova-teacher && git pull && cd apps/nova-teacher && nohup setsid docker compose -p nova-teacher up -d --build > /opt/nova-teacher/update.log 2>&1 &
```

## التراجع
`docker compose -p nova-teacher down` يوقف كل شيء. لا تبعية في الاتجاه المعاكس: إن غاب NOVA Teacher تبقى المنصة كما هي، والردود المنشورة تبقى تحت التعليقات.
