import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { homeFor } from '@/lib/role-home'
import type { DatabaseHandle } from '@/server/db/connect'
import { users } from '@/server/db/schema'
import type { Actor } from '@/server/lib/actor'
import { setUserStatus } from '@/server/services/admin.service'
import { codMoneySummary, listCodPending } from '@/server/services/cod-money.service'
import { createStaffAccount } from '@/server/services/confirmer.service'
import { execOverview, execStudentFile, listOnlinePayments } from '@/server/services/exec.service'
import { invoiceSummary, listInvoices } from '@/server/services/invoices.service'
import { platformRevenue } from '@/server/services/platform-revenue.service'
import { assignTicket, getTicket, listTicketsAdmin, openTicket, replyTicket, setTicketStatus, supportStats } from '@/server/services/support.service'
import { teacherDues } from '@/server/services/teacher-share.service'
import { actorOf, makeAdmin, makeStudent, makeTeacher, setupDb } from './helpers'

let h: DatabaseHandle
let admin: Actor
let exec: Actor
let confirmer: Actor
let teacher: Actor
let student: Actor

const month = new Date().toISOString().slice(0, 7)

beforeAll(async () => {
  h = await setupDb()
  admin = await makeAdmin(h.db)
  const e = await createStaffAccount(h.db, admin, { email: 'exec-' + Date.now() + '@test.dz', password: 'Exec@123456', fullName: 'المدير التنفيذي', phone: '0560097169', role: 'EXECUTIVE' })
  exec = await actorOf(h.db, e.userId)
  const c = await createStaffAccount(h.db, admin, { email: 'conf-' + Date.now() + '@test.dz', password: 'Conf@123456', fullName: 'موظف تأكيد', phone: '0771230000', role: 'CONFIRMER' })
  confirmer = await actorOf(h.db, c.userId)
  teacher = await makeTeacher(h.db, admin, 'أستاذ')
  student = await makeStudent(h.db, 'تلميذ المدير')
})

afterAll(async () => {
  await h.close()
})

describe('المدير التنفيذي (17 ديسمبر 2026): كل شيء ما عدا المداخيل', () => {
  it('حسابه بدور EXECUTIVE، وبيته /exec', () => {
    expect(exec.role).toBe('EXECUTIVE')
    expect(homeFor('EXECUTIVE')).toBe('/exec')
  })

  it('المداخيل والفواتير ونصيب الأساتذة ومال الدفع عند الاستلام مغلقة عليه في الخدمات نفسها', async () => {
    await expect(platformRevenue(h.db, exec, month)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(codMoneySummary(h.db, exec, month)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(listCodPending(h.db, exec)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(teacherDues(h.db, exec, month)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(listInvoices(h.db, exec)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(invoiceSummary(h.db, exec, month)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('الرئيسية: أعداد فقط، لا حقل مالي', async () => {
    const o = await execOverview(h.db, exec)
    const keys = JSON.stringify(Object.keys(o)) + JSON.stringify(Object.keys(o.payments))
    expect(keys).not.toMatch(/dzd|amount|revenue|income|sum\b/i)
    expect(o.studentsTotal).toBeGreaterThanOrEqual(1)
    await expect(execOverview(h.db, confirmer)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(execOverview(h.db, student)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('الدفع الإلكتروني: له وللمشرف فقط', async () => {
    expect(await listOnlinePayments(h.db, exec)).toEqual([])
    await expect(listOnlinePayments(h.db, confirmer)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(listOnlinePayments(h.db, student)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('يعطّل حساب تلميذ ويعيد تفعيله، ولا يمسّ حسابات الأساتذة والموظفين', async () => {
    await setUserStatus(h.db, exec, student.userId, 'DISABLED')
    let [u] = await h.db.select({ status: users.status }).from(users).where(eq(users.id, student.userId))
    expect(u?.status).toBe('DISABLED')
    await setUserStatus(h.db, exec, student.userId, 'ACTIVE')
    ;[u] = await h.db.select({ status: users.status }).from(users).where(eq(users.id, student.userId))
    expect(u?.status).toBe('ACTIVE')
    await expect(setUserStatus(h.db, exec, teacher.userId, 'DISABLED')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(setUserStatus(h.db, exec, confirmer.userId, 'DISABLED')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(setUserStatus(h.db, exec, admin.userId, 'DISABLED')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(setUserStatus(h.db, confirmer, student.userId, 'DISABLED')).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('ملف التلميذ: للتلاميذ فقط، لا لموظف أو أستاذ', async () => {
    const f = await execStudentFile(h.db, exec, student.userId)
    expect(f.fullName).toBe('تلميذ المدير')
    expect(f.machine).toEqual([])
    await expect(execStudentFile(h.db, exec, teacher.userId)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(execStudentFile(h.db, exec, admin.userId)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('الشكاوى: يقرأ ويردّ ويغيّر الحالة، والشكوى عن أستاذ لا يراها', async () => {
    const normal = await openTicket(h.db, student, { kind: 'ACCESS', subject: 'الدورة لم تُفعَّل', body: 'دفعت بالبطاقة ولم تُفتح الدورة.' })
    const sensitive = await openTicket(h.db, student, { kind: 'TEACHER', subject: 'شكوى عن أستاذ', body: 'تفاصيل حسّاسة عن الأستاذ.' })
    expect(sensitive.isSensitive).toBe(true)

    const list = await listTicketsAdmin(h.db, exec)
    expect(list.map((t) => t.id)).toContain(normal.id)
    expect(list.map((t) => t.id)).not.toContain(sensitive.id)
    const stats = await supportStats(h.db, exec)
    expect(stats.sensitive).toBe(0)
    expect((await supportStats(h.db, admin)).sensitive).toBe(1)

    await expect(getTicket(h.db, exec, sensitive.id)).rejects.toMatchObject({ code: 'TICKET_NOT_FOUND' })
    await expect(replyTicket(h.db, exec, sensitive.id, 'ردّ')).rejects.toMatchObject({ code: 'TICKET_NOT_FOUND' })
    await expect(setTicketStatus(h.db, exec, sensitive.id, 'CLOSED')).rejects.toMatchObject({ code: 'TICKET_NOT_FOUND' })

    await replyTicket(h.db, exec, normal.id, 'تحقّقنا: فُعّلت دورتك الآن.')
    let asOwner = await getTicket(h.db, student, normal.id)
    expect(asOwner.ticket.status).toBe('WAITING_USER')
    expect(asOwner.messages.at(-1)).toMatchObject({ isStaff: true, authorName: 'المدير التنفيذي' })
    await setTicketStatus(h.db, exec, normal.id, 'RESOLVED')
    asOwner = await getTicket(h.db, student, normal.id)
    expect(asOwner.ticket.status).toBe('RESOLVED')

    // الإسناد للمشرف وحده
    await expect(assignTicket(h.db, exec, normal.id, admin.userId)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    // موظف التأكيد لا يرى الشكاوى
    await expect(listTicketsAdmin(h.db, confirmer)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })
})
