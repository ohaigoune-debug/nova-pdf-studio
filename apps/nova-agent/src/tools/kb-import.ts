/**
 * استيراد أسئلة متكررة معتمدة من ملف JSON (مصفوفة {title, questions[], answer}):
 *   docker exec -i nova-agent-nova-agent-1 node dist/tools/kb-import.js < faq.json
 * يحدّث السؤال إن كان عنوانه موجودًا، ويضيفه إن لم يكن. الأسعار لا تُكتب هنا أبدًا (تأتي من المنصة).
 */
import { createDb } from '../db/index.js'
import { addDocument } from '../kb/index.js'

type Item = { title: string; questions: string[]; answer: string }

async function main() {
  const chunks: Buffer[] = []
  for await (const c of process.stdin) chunks.push(c as Buffer)
  const items = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Item[]
  const db = await createDb(process.env.DATABASE_URL ?? '')
  let added = 0
  let updated = 0
  for (const it of items) {
    if (/\d{3,}\s*(دج|da|dzd)/i.test(it.answer)) throw new Error(`«${it.title}»: لا أسعار في قاعدة المعرفة`)
    const ex = (await db.query<{ id: string }>(`SELECT id FROM kb_documents WHERE kind='faq' AND title=$1`, [it.title])).rows[0]
    if (ex) {
      await db.query(`UPDATE kb_documents SET questions=$2, answer=$3, status='approved', updated_at=now() WHERE id=$1`, [ex.id, it.questions.join('\n'), it.answer])
      updated++
    } else {
      await addDocument(db, { kind: 'faq', title: it.title, questions: it.questions.join('\n'), answer: it.answer, status: 'approved' }, 'owner-import')
      added++
    }
  }
  const n = (await db.query<{ n: number }>(`SELECT count(*)::int n FROM kb_documents WHERE kind='faq' AND status='approved'`)).rows[0]!.n
  console.log(`✓ أُضيف ${added} وحُدِّث ${updated} — مجموع الأسئلة المعتمدة: ${n}`)
  await db.close()
}
main().catch((e) => {
  console.error('✗', (e as Error).message)
  process.exit(1)
})
