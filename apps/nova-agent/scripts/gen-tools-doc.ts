/** يولّد docs/MCP_TOOLS.md من src/policy/catalog.ts — شغّل: npm run docs:tools */
import { writeFileSync } from 'node:fs'
import { z } from 'zod'
import { TOOLS } from '../src/policy/catalog.js'

function shape(s: z.ZodTypeAny): string {
  const d = s._def
  if (s instanceof z.ZodDefault) return `${shape(d.innerType)} = ${JSON.stringify(d.defaultValue())}`
  if (s instanceof z.ZodOptional) return `${shape(d.innerType)}?`
  if (s instanceof z.ZodNullable) return `${shape(d.innerType)} | null`
  if (s instanceof z.ZodObject) {
    const e = Object.entries(s.shape as Record<string, z.ZodTypeAny>)
    return e.length ? `{ ${e.map(([k, v]) => `${k}: ${shape(v)}`).join(', ')} }` : '{}'
  }
  if (s instanceof z.ZodArray) return `${shape(d.type)}[]`
  if (s instanceof z.ZodEnum) return (d.values as string[]).map((v) => `'${v}'`).join(' | ')
  if (s instanceof z.ZodLiteral) return JSON.stringify(d.value)
  if (s instanceof z.ZodRecord) return `Record<string, ${shape(d.valueType)}>`
  if (s instanceof z.ZodString) return (d.checks as { kind: string }[]).some((c) => c.kind === 'uuid') ? 'uuid' : (d.checks as { kind: string }[]).some((c) => c.kind === 'datetime') ? 'ISO-date' : 'string'
  if (s instanceof z.ZodNumber) return (d.checks as { kind: string }[]).some((c) => c.kind === 'int') ? 'int' : 'number'
  if (s instanceof z.ZodBoolean) return 'boolean'
  return 'unknown'
}

const ACCESS: Record<string, string> = { read: 'قراءة', safe_write: 'كتابة آمنة', approval_only: 'طلب موافقة فقط' }
const CAT: Record<string, string> = { student: 'أدوات التلاميذ', sales: 'الدورات والمبيعات', orders: 'الطلبات والتوصيل', support: 'الدعم التقني', social: 'التواصل', admin: 'الإدارة' }

let md = `# NOVA AGENT — أدوات MCP\n\n> مولَّد آليًّا من \`src/policy/catalog.ts\` (${TOOLS.length} أداة). لا تعدّله يدويًا.\n\n`
md += `**العنوان:** \`https://agent.madrasadz.com/mcp\` — OAuth 2.0 (Authorization Code + PKCE، تسجيل عميل ديناميكي) كما في Nova Social.\n\n`
md += `**قواعد عامة (في الخادم):** كل نداء يمر بـ\`authorize()\` ثم يُتحقق من مدخلاته ومخرجاته بـzod، ويُسجَّل في \`mcp_calls\` (الأداة، المستدعي، المدة، النتيجة، المدخلات بعد التنقية). أدوات التلميذ لا تقبل \`studentId\` من الروبوت: التلميذ يؤخذ من منحة التحقق.\n\n`
md += `**غير موجودة عمدًا:** تفعيل/تمديد اشتراك، تغيير سعر، تخفيض، إلغاء طلب، استرجاع، حذف حساب، تعديل نتيجة/دفع/صلاحيات — بدلها \`request_admin_approval\`.\n\n`
md += `المستدعون: \`agent_auto\` = الرد الآلي في محادثة، \`staff\` = موظف دعم، \`admin\` = المدير.\n`
for (const cat of Object.keys(CAT)) {
  md += `\n## ${CAT[cat]}\n\n| الأداة | الوصول | المستدعون | تحقق التلميذ | شخصية | المدخلات | المخرجات |\n|---|---|---|---|---|---|---|\n`
  for (const t of TOOLS.filter((x) => x.category === cat)) {
    md += `| \`${t.name}\`<br>${t.description} | ${ACCESS[t.access]} | ${t.callers.join(', ')} | ${t.needsVerifiedStudent ? 'نعم' : '—'} | ${t.personal ? 'نعم' : '—'} | \`${shape(t.input).replace(/\|/g, '\\|')}\` | \`${shape(t.output).replace(/\|/g, '\\|')}\` |\n`
  }
}
writeFileSync(new URL('../docs/MCP_TOOLS.md', import.meta.url), md)
console.log('MCP_TOOLS.md:', TOOLS.length, 'tools')
