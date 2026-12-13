# NOVA AGENT — دليل النشر

> **لم يُنشر شيء بعد.** هذا الدليل يُطبَّق بعد موافقتك في المرحلة 8. لا تغيير في `/opt/madrasa/platform` ولا في Nova Social.

## البنية على Contabo

```
/opt/nova-agent/              ← مجلد مستقل (مثل /opt/nova-social)
  docker-compose.yml          ← nova-agent (API + MCP + webhooks) · nova-worker · nova-db (postgres16 + pgvector) · cloudflared
  .env                        ← من .env.example (أذونات 600)
  data/backups/
```

- **حدود الموارد** في compose: `cpus: 2`، `mem_limit: 2g` للخدمة، `1g` للقاعدة — كي لا تؤثر على المنصة أو الفيديو.
- لا منفذ منشور على الإنترنت: نفق Cloudflare `agent.madrasadz.com → nova-agent:8790`.
- نموذج محلي (Ollama) **غير مفعّل افتراضيًّا** على هذا الخادم (انظر PROJECT_PLAN، العائق 4).

## الخطوات (المرحلة 8)

1. Cloudflare ← Zero Trust ← Tunnels ← نفق `nova-agent` ← Public hostname: `agent.madrasadz.com` → `http://nova-agent:8790`.
2. أمر تثبيت واحد يعمل في الخلفية ويصمد أمام انقطاع الاتصال (سيصلك بالبريد كالعادة):
   `nohup bash /opt/nova-agent/setup.sh > /opt/nova-agent/install.log 2>&1 &`
3. تطبيق Meta «Nova Agent»: Webhook URL `https://agent.madrasadz.com/webhooks/meta`، الحقول: `messages`, `messaging_postbacks`, `message_echoes`, `feed` (فيسبوك)، `messages`, `comments` (إنستغرام).
4. في المنصة: دمج فرع `nova-agent-gateway` **بموافقتك** (يضيف الترحيل 0066: جدولان جديدان فقط)، ثم `NOVA_AGENT_SERVICE_KEY` في `.env` المنصة (القيمة نفسها `PLATFORM_SERVICE_KEY` في Nova Agent) وإعادة تشغيل التطبيق بالأمر المعتاد. دون المفتاح تبقى البوابة مطفأة (503).
5. إضافة الموصل المخصص في Claude: `https://agent.madrasadz.com/mcp`.
6. التحقق: `curl https://agent.madrasadz.com/health` ⇒ `{"ok":true,"db":true,"queue":…}`.

## Staging أولًا

الإعداد نفسه باسم `agent-staging.madrasadz.com` وقاعدة منفصلة، وتطبيق Meta في وضع التطوير — المختبرون فقط. الإنتاج بعد نجاح TEST_REPORT كاملًا.

## TestFlight (تطبيق الإدارة)

`apps/nova-agent/ios` (XcodeGen) + سير عمل GitHub Actions مثل Nova Social، بالفريق نفسه «Oussama Haigoune». رفع إلى TestFlight فقط؛ **لا App Store دون موافقتك**.

## التراجع

`docker compose -p nova-agent down` يوقف كل شيء دون أي أثر على المنصة (لا تبعية في الاتجاه المعاكس: إن غاب Nova Agent ترجع البوابة 503 ولا تتأثر بقية المنصة).
