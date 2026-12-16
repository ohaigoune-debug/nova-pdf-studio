import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "@/server/db/connect";
import { ccInbound, supportMessages } from "@/server/db/schema";
import type { Actor } from "@/server/lib/actor";
import {
  listOwnerInbox,
  OWNER_TOOLS,
  ownerInboxEnabled,
  runOwnerTool,
} from "@/server/services/agent-inbox.service";
import {
  getCallCenterConfig,
  recordInbound,
} from "@/server/services/call-center.service";
import { openTicket, replyTicket } from "@/server/services/support.service";
import { makeAdmin, makeStudent, setupDb } from "./helpers";

let h: DatabaseHandle;
let admin: Actor;
let amine: Actor;

beforeAll(async () => {
  process.env.UPLOADS_DIR = mkdtempSync(join(tmpdir(), "inbox-uploads-"));
  h = await setupDb();
  admin = await makeAdmin(h.db);
  amine = await makeStudent(h.db, "أمين بن علي");
});

afterAll(async () => {
  await h.close();
});

describe("صندوق وارد المالك لـ Nova Agent", () => {
  it("مطفأ ما لم يُفعَّل صراحة", () => {
    delete process.env.NOVA_AGENT_OWNER_INBOX;
    expect(ownerInboxEnabled()).toBe(false);
    process.env.NOVA_AGENT_OWNER_INBOX = "on";
    expect(ownerInboxEnabled()).toBe(true);
    expect(OWNER_TOOLS).toContain("list_owner_inbox");
  });

  it("تذكرة جديدة + رد التلميذ + رد الموظف تظهر بالترتيب، والحساسة دون نص", async () => {
    const since = new Date(Date.now() - 1000).toISOString();
    const t = await openTicket(h.db, amine, {
      kind: "DELIVERY",
      subject: "الكتب لم تصل",
      body: "طلبت الاشتراك السنوي ولم تصلني الكتب",
    });
    await replyTicket(h.db, admin, t.id, "ستصلك هذا الأسبوع");
    await replyTicket(h.db, amine, t.id, "شكرًا");
    await replyTicket(h.db, admin, t.id, "ملاحظة داخلية", { internal: true });
    await openTicket(h.db, amine, {
      kind: "TEACHER",
      subject: "شكوى",
      body: "نص حساس عن أستاذ",
    });

    const { events } = await listOwnerInbox(h.db, { since });
    const msgs = events.filter((e) => e.type === "ticket_message");
    expect(
      msgs.map((e) =>
        e.type === "ticket_message" ? [e.from, e.isFirst, e.text] : null,
      ),
    ).toEqual([
      ["student", true, "طلبت الاشتراك السنوي ولم تصلني الكتب"],
      ["staff", false, "ستصلك هذا الأسبوع"],
      ["student", false, "شكرًا"],
      ["student", true, null],
    ]);
    const first = msgs[0]!;
    expect(first).toMatchObject({
      ticketNumber: t.number,
      subject: "الكتب لم تصل",
      kindAr: "التوصيل",
      sensitive: false,
    });
    expect(msgs[3]).toMatchObject({ sensitive: true, kindAr: "شكوى عن أستاذ" });
    expect(JSON.stringify(events)).not.toContain("ملاحظة داخلية");
    expect(JSON.stringify(events)).not.toContain("نص حساس");
  });

  it("المؤشر: لا يُعاد ما سُحب من قبل", async () => {
    const { now } = await listOwnerInbox(h.db, {});
    const { events } = await listOwnerInbox(h.db, { since: now });
    expect(events).toHaveLength(0);
  });

  it("الرد على تذكرة من Nova يُكتب باسم المالك", async () => {
    const t = await openTicket(h.db, amine, {
      kind: "ACCESS",
      subject: "لا أرى الدروس",
      body: "الدورة لا تظهر",
    });
    const r = (await runOwnerTool(h.db, "reply_support_ticket", {
      ticketId: t.id,
      text: "فعّلناها لك الآن",
    })) as { id: string };
    const [m] = await h.db
      .select()
      .from(supportMessages)
      .where(eq(supportMessages.id, r.id));
    expect(m).toMatchObject({
      authorUserId: admin.userId,
      body: "فعّلناها لك الآن",
      isInternal: false,
    });
    await expect(
      runOwnerTool(h.db, "reply_support_ticket", {
        ticketId: t.id,
        text: "  ",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(
      runOwnerTool(h.db, "reply_support_ticket", { ticketId: "x", text: "ok" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("رسالة صوتية: تظهر بالرقم، ويُجلب صوتها، وتُغلق بملاحظة", async () => {
    const since = new Date(Date.now() - 1000).toISOString();
    const cfg = await getCallCenterConfig(h.db);
    const audio = Buffer.from("RIFF0000WAVEfmt fake audio");
    const r = await recordInbound(h.db, cfg, {
      phone: "0550000009",
      simSlot: 2,
      choice: "3",
      durationSec: 35,
      recording: { bytes: audio, mime: "audio/wav" },
    });
    const { events } = await listOwnerInbox(h.db, { since });
    const v = events.find((e) => e.type === "voicemail");
    expect(v).toMatchObject({
      id: r.id,
      phone: "0550000009",
      simSlot: 2,
      choice: "3",
      durationSec: 35,
      hasRecording: true,
    });
    expect(JSON.stringify(v)).not.toContain("recordingKey");
    const a = (await runOwnerTool(h.db, "get_voicemail_audio", {
      id: r.id,
    })) as { mime: string; base64: string };
    expect(a.mime).toBe("audio/wav");
    expect(Buffer.from(a.base64, "base64").equals(audio)).toBe(true);
    await runOwnerTool(h.db, "resolve_voicemail", {
      id: r.id,
      note: "اتصلت به",
    });
    const [row] = await h.db
      .select()
      .from(ccInbound)
      .where(eq(ccInbound.id, r.id));
    expect(row).toMatchObject({
      status: "DONE",
      handledNote: "اتصلت به",
      handledByUserId: admin.userId,
    });
  });
});
