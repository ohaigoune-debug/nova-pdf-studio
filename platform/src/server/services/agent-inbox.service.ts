/**
 * صندوق وارد المالك لـ Nova Agent (16 ديسمبر 2026).
 *
 * يسحب Nova Agent من هنا كل دقيقة ما يحتاج تدخّل المالك في المنصة:
 *   - رسائل تذاكر الدعم والشكاوى (رسائل التلاميذ، وردود الموظفين والمساعد الذكي ليبقى الخيط كاملًا)
 *   - المكالمات الواردة إلى مركز الاتصال ورسائلها الصوتية
 * ويرد المالك من تطبيق Nova: الرد على تذكرة يُكتب في المنصة باسمه، و«تمّت معالجة» رسالة صوتية تغلقها.
 *
 * لا يعمل إلا إن فُعّل صراحة: NOVA_AGENT_OWNER_INBOX=on (إضافةً إلى مفتاح البوابة).
 * لا يمسّ الطلبات ولا الاشتراكات ولا الأسعار ولا الحسابات.
 */
import { and, asc, eq, gt, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import {
  ccInbound,
  orders,
  profiles,
  supportMessages,
  supportTickets,
  users,
} from "@/server/db/schema";
import type { Actor } from "@/server/lib/actor";
import { AppError, assertUuid } from "@/server/lib/errors";
import { readRecording, resolveInbound } from "./call-center.service";
import { replyTicket, SUPPORT_KIND_AR } from "./support.service";

export const OWNER_TOOLS = [
  "list_owner_inbox",
  "reply_support_ticket",
  "get_voicemail_audio",
  "resolve_voicemail",
] as const;
export const ownerInboxEnabled = () =>
  (process.env.NOVA_AGENT_OWNER_INBOX ?? "").trim().toLowerCase() === "on";

/** أول نافذة سحب حين لا يملك Nova مؤشرًا بعد */
const FIRST_WINDOW_MS = 3 * 86_400_000;
const MAX_EVENTS = 100;

export type InboxEvent =
  | {
      type: "ticket_message";
      id: string;
      at: string;
      ticketId: string;
      ticketNumber: number;
      kind: string;
      kindAr: string;
      subject: string;
      sensitive: boolean;
      from: "student" | "staff" | "ai";
      authorName: string | null;
      isFirst: boolean;
      text: string | null;
      hasFile: boolean;
    }
  | {
      type: "voicemail";
      id: string;
      at: string;
      phone: string;
      simSlot: number | null;
      choice: string | null;
      durationSec: number | null;
      hasRecording: boolean;
      customerName: string | null;
      orderNumber: string | null;
    };

/** المالك: أقدم مشرف عام نشط — ردوده من Nova تظهر في المنصة باسمه */
async function ownerActor(db: Db): Promise<Actor> {
  const [u] = await db
    .select({ id: users.id, fullName: profiles.fullName })
    .from(users)
    .leftJoin(profiles, eq(profiles.userId, users.id))
    .where(
      and(
        eq(users.role, "SUPER_ADMIN"),
        isNull(users.deletedAt),
        eq(users.status, "ACTIVE"),
      ),
    )
    .orderBy(asc(users.createdAt))
    .limit(1);
  if (!u) throw new AppError("NOT_FOUND");
  return {
    userId: u.id,
    role: "SUPER_ADMIN",
    fullName: u.fullName ?? "",
    email: "",
    workspaceId: null,
    teacherId: null,
    studentId: null,
  } as Actor;
}

const str = (v: unknown, max: number) =>
  typeof v === "string" ? v.slice(0, max) : "";

export async function listOwnerInbox(
  db: Db,
  input: Record<string, unknown>,
  now = new Date(),
): Promise<{ events: InboxEvent[]; now: string }> {
  const raw = str(input.since, 40);
  const parsed = raw ? new Date(raw) : null;
  const since =
    parsed && !Number.isNaN(parsed.getTime())
      ? parsed
      : new Date(now.getTime() - FIRST_WINDOW_MS);
  const limit = Math.max(
    1,
    Math.min(MAX_EVENTS, Number(input.limit) || MAX_EVENTS),
  );

  const msgs = await db
    .select({
      id: supportMessages.id,
      at: supportMessages.createdAt,
      body: supportMessages.body,
      fileId: supportMessages.fileId,
      isAi: supportMessages.isAi,
      authorUserId: supportMessages.authorUserId,
      ticketId: supportTickets.id,
      ticketNumber: supportTickets.number,
      ticketOwner: supportTickets.userId,
      kind: supportTickets.kind,
      subject: supportTickets.subject,
      sensitive: supportTickets.isSensitive,
      authorName: profiles.fullName,
    })
    .from(supportMessages)
    .innerJoin(supportTickets, eq(supportTickets.id, supportMessages.ticketId))
    .leftJoin(profiles, eq(profiles.userId, supportMessages.authorUserId))
    .where(
      and(
        gt(supportMessages.createdAt, since),
        eq(supportMessages.isInternal, false),
      ),
    )
    .orderBy(asc(supportMessages.createdAt))
    .limit(limit);

  // أول رسالة في كل تذكرة = نص فتحها
  const ticketIds = [...new Set(msgs.map((m) => m.ticketId))];
  const firsts = new Set<string>();
  if (ticketIds.length) {
    const all = await db
      .select({
        id: supportMessages.id,
        ticketId: supportMessages.ticketId,
        at: supportMessages.createdAt,
      })
      .from(supportMessages)
      .where(inArray(supportMessages.ticketId, ticketIds))
      .orderBy(asc(supportMessages.createdAt));
    const seen = new Set<string>();
    for (const r of all) {
      if (seen.has(r.ticketId)) continue;
      seen.add(r.ticketId);
      firsts.add(r.id);
    }
  }

  const calls = await db
    .select({
      id: ccInbound.id,
      at: ccInbound.createdAt,
      phone: ccInbound.phone,
      simSlot: ccInbound.simSlot,
      choice: ccInbound.choice,
      durationSec: ccInbound.durationSec,
      recordingKey: ccInbound.recordingKey,
      customerName: orders.customerName,
      orderNumber: orders.number,
    })
    .from(ccInbound)
    .leftJoin(orders, eq(orders.id, ccInbound.orderId))
    .where(gt(ccInbound.createdAt, since))
    .orderBy(asc(ccInbound.createdAt))
    .limit(limit);

  const events: InboxEvent[] = [
    ...msgs.map((m): InboxEvent => ({
      type: "ticket_message",
      id: m.id,
      at: m.at.toISOString(),
      ticketId: m.ticketId,
      ticketNumber: m.ticketNumber,
      kind: m.kind,
      kindAr: SUPPORT_KIND_AR[m.kind as keyof typeof SUPPORT_KIND_AR] ?? m.kind,
      subject: m.subject,
      sensitive: m.sensitive,
      from: m.isAi
        ? "ai"
        : m.authorUserId === m.ticketOwner
          ? "student"
          : "staff",
      authorName: m.authorName ?? null,
      isFirst: firsts.has(m.id),
      // الشكوى الحساسة (عن أستاذ) لا يخرج نصها من المنصة: تُفتح هناك
      text: m.sensitive ? null : m.body.slice(0, 2000),
      hasFile: Boolean(m.fileId),
    })),
    ...calls.map((c): InboxEvent => ({
      type: "voicemail",
      id: c.id,
      at: c.at.toISOString(),
      phone: c.phone,
      simSlot: c.simSlot,
      choice: c.choice,
      durationSec: c.durationSec,
      hasRecording: Boolean(c.recordingKey),
      customerName: c.customerName ?? null,
      orderNumber: c.orderNumber ?? null,
    })),
  ]
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    .slice(0, limit);
  return { events, now: now.toISOString() };
}

export async function runOwnerTool(
  db: Db,
  tool: string,
  input: Record<string, unknown>,
): Promise<unknown> {
  switch (tool) {
    case "list_owner_inbox":
      return listOwnerInbox(db, input);
    case "reply_support_ticket": {
      const ticketId = str(input.ticketId, 40);
      assertUuid(ticketId, "NOT_FOUND");
      const text = str(input.text, 4000).trim();
      if (!text) throw new AppError("VALIDATION", { field: "text" });
      return replyTicket(db, await ownerActor(db), ticketId, text);
    }
    case "get_voicemail_audio": {
      const id = str(input.id, 40);
      const r = await readRecording(db, await ownerActor(db), id);
      return { mime: r.mime, base64: r.bytes.toString("base64") };
    }
    case "resolve_voicemail": {
      const id = str(input.id, 40);
      const note = str(input.note, 500).trim() || null;
      await resolveInbound(db, await ownerActor(db), id, note);
      return { ok: true };
    }
  }
  throw new AppError("NOT_FOUND");
}
