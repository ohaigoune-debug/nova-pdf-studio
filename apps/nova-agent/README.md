# NOVA AGENT — Intelligent Digital Employee

الموظف الرقمي لمنصة مدرسة: رسائل وتعليقات فيسبوك وإنستغرام، خادم MCP، موافقات إدارية، لوحة تحكم وتطبيق آيفون.

| الملف | المحتوى |
|---|---|
| [docs/PROJECT_PLAN.md](docs/PROJECT_PLAN.md) | نتيجة الفحص، العوائق، المراحل |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | البنية والمحرك الهجين |
| [docs/MCP_TOOLS.md](docs/MCP_TOOLS.md) | الأدوات الـ46 (مولَّد من الشيفرة: `npm run docs:tools`) |
| [docs/AI_ENGINES.md](docs/AI_ENGINES.md) | المحركات الستة، الأولوية، قواعد المدفوع |
| [docs/SECURITY_POLICY.md](docs/SECURITY_POLICY.md) | الصلاحيات، التحقق، الحقن، الأسرار |
| [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md) | قاعدة `nova_agent` |
| [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md) | ما أُنجز وما بقي |
| [docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md) | النشر (بعد الموافقة فقط) |
| [docs/TEST_REPORT.md](docs/TEST_REPORT.md) | نتائج الاختبارات وشروط القبول |

```bash
npm install && npm run typecheck && npm test
npm run simulate   # محاكاة 1000 رسالة/يوم
```

- لوحة الويب: `https://agent.madrasadz.com/admin`
- تطبيق الآيفون: `ios/` (XcodeGen) — يُبنى ويُرفع إلى TestFlight من GitHub Actions
