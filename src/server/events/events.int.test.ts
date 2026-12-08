import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { redis } from "@/lib/redis";
import { planCampaign } from "@/server/dispatch/plan";
import { signToken } from "@/server/mail/tokens";
import { trackingQueue } from "@/server/queue/queues";
import { createCampaignFixture } from "../../../tests/fixtures/db";
import { processMtaBatch } from "./ingest";
import { processTrackingHit } from "./tracking";

vi.mock("@/auth", () => ({ auth: async () => null })); // public routes; Auth.js never called
const pixel = await import("@/app/api/v1/t/o/[token]/route");
const click = await import("@/app/api/v1/t/c/[token]/route");
const oneClick = await import("@/app/api/v1/t/u/[token]/route");

const deps = () => ({ db: prisma, redis: redis(), mta: null });
const ts = Math.floor(Date.now() / 1000);
const kumo = (
  type: string,
  emsId: string,
  recipient: string,
  extra: Record<string, unknown> = {},
) => ({
  type,
  id: randomUUID().replace(/-/g, ""),
  recipient,
  timestamp: ts,
  meta: { extra: { ems_id: emsId } },
  ...extra,
});

async function injected(recipients = 3) {
  const f = await createCampaignFixture(prisma, { recipients });
  await prisma.message.updateMany({
    where: { campaignId: f.campaign.id },
    data: { status: "INJECTED", injectedAt: new Date(Date.now() - 3_600_000) },
  });
  return f;
}

afterAll(async () => {
  await trackingQueue().close();
  await prisma.$disconnect();
  redis().disconnect();
});

describe("processMtaBatch", () => {
  it("a duplicate webhook batch creates each event once and applies side effects once", async () => {
    const f = await injected(2);
    const [m0, m1] = f.messages;
    if (!m0 || !m1) throw new Error("fixture");
    const batch = [kumo("Delivery", m0.id, m0.email), kumo("Delivery", m1.id, m1.email)];

    const first = await processMtaBatch(deps(), batch);
    const second = await processMtaBatch(deps(), batch);

    expect(first).toMatchObject({ inserted: 2, duplicates: 0 });
    expect(second).toMatchObject({ inserted: 0, duplicates: 2 });
    expect(
      await prisma.event.count({ where: { campaignId: f.campaign.id, type: "DELIVERED" } }),
    ).toBe(2);
    const message = await prisma.message.findUniqueOrThrow({ where: { id: m0.id } });
    expect(message.status).toBe("DELIVERED");
    expect(message.mtaQueueId).toBe(batch[0]?.id);
  });

  it("hard bounces and complaints suppress globally; soft bounces and deferrals do not", async () => {
    const f = await injected(4);
    const [hard, soft, defer, complain] = f.messages;
    if (!hard || !soft || !defer || !complain) throw new Error("fixture");
    const r = await processMtaBatch(deps(), [
      kumo("Bounce", hard.id, hard.email, { bounce_classification: "InvalidRecipient" }),
      kumo("Bounce", soft.id, soft.email, { bounce_classification: "QuotaIssues" }),
      kumo("TransientFailure", defer.id, defer.email),
      kumo("Delivery", complain.id, complain.email),
      {
        type: "Feedback",
        id: randomUUID().replace(/-/g, ""),
        recipient: "bounces@bounce.x.test",
        timestamp: ts,
        feedback_report: {
          supplemental_trace: { recipient: complain.email, extra: { ems_id: complain.id } },
        },
      },
    ]);
    expect(r).toMatchObject({ inserted: 5, suppressed: 2 });
    const suppressions = await prisma.suppression.findMany({
      where: { email: { in: f.messages.map((m) => m.email) } },
      select: { email: true, reason: true },
    });
    expect(new Map(suppressions.map((s) => [s.email, s.reason]))).toEqual(
      new Map([
        [hard.email, "HARD_BOUNCE"],
        [complain.email, "COMPLAINT"],
      ]),
    );
    const statuses = await prisma.message.findMany({
      where: { campaignId: f.campaign.id },
      select: { id: true, status: true },
    });
    const status = new Map(statuses.map((s) => [s.id, s.status]));
    expect(status.get(hard.id)).toBe("BOUNCED_HARD");
    expect(status.get(soft.id)).toBe("BOUNCED_SOFT");
    expect(status.get(defer.id)).toBe("DEFERRED");
    expect(status.get(complain.id)).toBe("DELIVERED");
  });

  it("never downgrades: a late deferral after delivery keeps DELIVERED; an async bounce overrides it", async () => {
    const f = await injected(1);
    const m = f.messages[0];
    if (!m) throw new Error("fixture");
    await processMtaBatch(deps(), [kumo("Delivery", m.id, m.email)]);
    await processMtaBatch(deps(), [kumo("TransientFailure", m.id, m.email, { num_attempts: 3 })]);
    expect((await prisma.message.findUniqueOrThrow({ where: { id: m.id } })).status).toBe(
      "DELIVERED",
    );
    await processMtaBatch(deps(), [
      kumo("Bounce", m.id, m.email, { bounce_classification: "BadDomain" }),
    ]);
    expect((await prisma.message.findUniqueOrThrow({ where: { id: m.id } })).status).toBe(
      "BOUNCED_HARD",
    );
  });

  it("matches OOB bounces (no EMS id) by recipient and the pair's bounce domain", async () => {
    const f = await injected(1);
    const m = f.messages[0];
    if (!m) throw new Error("fixture");
    const domain = (
      await prisma.sendingDomain.findFirstOrThrow({ where: { pair: { id: f.pair.id } } })
    ).name;
    const r = await processMtaBatch(deps(), [
      {
        type: "OOB",
        id: "oob1",
        recipient: m.email,
        queue: `bounce.${domain}`,
        timestamp: ts,
        bounce_classification: "InvalidRecipient",
      },
    ]);
    expect(r).toMatchObject({ inserted: 1, unmatched: 0 });
    expect((await prisma.message.findUniqueOrThrow({ where: { id: m.id } })).status).toBe(
      "BOUNCED_HARD",
    );
  });

  it("counts records it cannot use instead of failing the batch", async () => {
    const r = await processMtaBatch(deps(), [
      { nope: true },
      kumo("Delivery", randomUUID(), "test-send@example.com"), // e.g. a test send: no message row
      { type: "AdminBounce", id: "x", recipient: "a@b.test", timestamp: ts },
    ]);
    expect(r).toMatchObject({ invalid: 1, unmatched: 1, ignored: 1, inserted: 0 });
  });

  it("pauses a pair automatically when complaints exceed 0.2% (EMS-PLAN §14)", async () => {
    const f = await injected(210);
    const deliveries = f.messages.map((m) => kumo("Delivery", m.id, m.email));
    const complaints = f.messages.slice(0, 1).map((m) => ({
      type: "Feedback",
      id: randomUUID().replace(/-/g, ""),
      recipient: "bounces@bounce.x.test",
      timestamp: ts,
      feedback_report: { supplemental_trace: { recipient: m.email, extra: { ems_id: m.id } } },
    }));
    const quiet = await processMtaBatch(deps(), deliveries);
    expect(quiet.pairsPaused).toEqual([]);
    const spike = await processMtaBatch(deps(), complaints);
    expect(spike.pairsPaused).toEqual([f.pair.id]);
    const pair = await prisma.sendingPair.findUniqueOrThrow({ where: { id: f.pair.id } });
    expect(pair.status).toBe("PAUSED");
    expect(pair.pausedReason).toMatch(/^auto: complaint rate 0\.48% > 0\.2%/);
    expect(
      await prisma.auditLog.count({ where: { action: "pair.auto_pause", entityId: f.pair.id } }),
    ).toBe(1);
  });

  it("suppresses an address after 3 soft bounces within 30 days", async () => {
    const f1 = await injected(1);
    const contactId = f1.messages[0]?.contactId ?? "";
    const email = f1.messages[0]?.email ?? "";
    const ids = [f1.messages[0]?.id ?? ""];
    for (let i = 0; i < 2; i++) {
      const other = await createCampaignFixture(prisma, { recipients: 0 });
      const id = randomUUID();
      await prisma.message.create({
        data: {
          id,
          campaignId: other.campaign.id,
          contactId,
          email,
          status: "INJECTED",
          pairId: other.pair.id,
        },
      });
      ids.push(id);
    }
    for (const [i, id] of ids.entries()) {
      const r = await processMtaBatch(deps(), [
        kumo("Bounce", id, email, { bounce_classification: "QuotaIssues" }),
      ]);
      expect(r.suppressed).toBe(i === 2 ? 1 : 0);
    }
    expect((await prisma.suppression.findUniqueOrThrow({ where: { email } })).reason).toBe(
      "SOFT_BOUNCE_LIMIT",
    );
  });
});

describe("processTrackingHit", () => {
  const human =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36";
  const hit = (
    kind: "open" | "click",
    messageId: string,
    extra: Partial<{ ip: string; userAgent: string | null; position: number }> = {},
  ) => ({
    kind,
    messageId,
    position: 0,
    ip: "203.0.113.9",
    userAgent: human,
    method: "GET",
    at: new Date().toISOString(),
    ...extra,
  });

  it("human opens set first_opened_at; Apple MPP opens are flagged and do not", async () => {
    const f = await injected(2);
    const [a, b] = f.messages;
    if (!a || !b) throw new Error("fixture");
    await processTrackingHit({ db: prisma, redis: redis() }, hit("open", a.id));
    await processTrackingHit(
      { db: prisma, redis: redis() },
      hit("open", b.id, { ip: "17.58.0.1" }),
    );
    const [ma, mb] = await Promise.all(
      [a, b].map((m) => prisma.message.findUniqueOrThrow({ where: { id: m.id } })),
    );
    expect(ma?.firstOpenedAt).not.toBeNull();
    expect(mb?.firstOpenedAt).toBeNull();
    expect(
      await prisma.event.count({ where: { messageId: b.id, type: "OPEN", isMachine: true } }),
    ).toBe(1);
  });

  it("clicks link to the campaign link and a burst across links is flagged as a bot", async () => {
    const f = await injected(1);
    const m = f.messages[0];
    if (!m) throw new Error("fixture");
    await prisma.campaignLink.createMany({
      data: [0, 1, 2].map((position) => ({
        campaignId: f.campaign.id,
        position,
        url: `https://example.com/${position}`,
      })),
    });
    for (const position of [0, 1, 2]) {
      await processTrackingHit({ db: prisma, redis: redis() }, hit("click", m.id, { position }));
    }
    const events = await prisma.event.findMany({
      where: { messageId: m.id, type: "CLICK" },
      orderBy: { createdAt: "asc" },
    });
    expect(events.map((e) => e.isMachine)).toEqual([false, false, true]);
    expect(events.every((e) => e.linkId)).toBe(true);
    const message = await prisma.message.findUniqueOrThrow({ where: { id: m.id } });
    expect(message.firstClickedAt).not.toBeNull();
    expect(message.firstOpenedAt).not.toBeNull(); // a click implies an open
  });

  it("ignores hits for unknown messages (test sends)", async () => {
    expect(
      await processTrackingHit({ db: prisma, redis: redis() }, hit("open", randomUUID())),
    ).toBe("ignored");
  });
});

describe("public tracking endpoints", () => {
  const secret = () => env().TOKEN_SIGNING_SECRET;
  const ctx = (token: string) => ({ params: Promise.resolve({ token }) });
  const get = (path: string) =>
    new NextRequest(`http://track.example.test${path}`, {
      headers: { "user-agent": "Mozilla/5.0 (X11) Firefox/133" },
    });

  it("the pixel always returns a GIF and only queues valid tokens", async () => {
    const f = await injected(1);
    const id = f.messages[0]?.id ?? "";
    const before = await trackingQueue().count();
    const good = await pixel.GET(
      get("/api/v1/t/o/x"),
      ctx(signToken({ kind: "open", messageId: id }, secret())),
    );
    const bad = await pixel.GET(get("/api/v1/t/o/x"), ctx("forged.token-value"));
    for (const res of [good, bad]) {
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/gif");
      expect(res.headers.get("cache-control")).toContain("no-store");
    }
    expect(await trackingQueue().count()).toBe(before + 1);
  });

  it("clicks redirect only to the campaign's stored URL; forged tokens get 404", async () => {
    const f = await injected(1);
    const id = f.messages[0]?.id ?? "";
    await prisma.campaignLink.create({
      data: { campaignId: f.campaign.id, position: 0, url: "https://example.com/offer?a=1" },
    });
    const ok = await click.GET(
      get("/api/v1/t/c/x"),
      ctx(signToken({ kind: "click", messageId: id, position: 0 }, secret())),
    );
    expect(ok.status).toBe(302);
    expect(ok.headers.get("location")).toBe("https://example.com/offer?a=1");
    const missing = await click.GET(
      get("/api/v1/t/c/x"),
      ctx(signToken({ kind: "click", messageId: id, position: 9 }, secret())),
    );
    expect(missing.status).toBe(404);
    const forged = await click.GET(
      get("/api/v1/t/c/x"),
      ctx(signToken({ kind: "click", messageId: id }, "x".repeat(40))),
    );
    expect(forged.status).toBe(404);
    const wrongKind = await click.GET(
      get("/api/v1/t/c/x"),
      ctx(signToken({ kind: "open", messageId: id }, secret())),
    );
    expect(wrongKind.status).toBe(404);
  });

  it("one-click POST suppresses immediately, is idempotent, and the address is never planned again", async () => {
    const f = await injected(1);
    const m = f.messages[0];
    if (!m) throw new Error("fixture");
    const token = signToken({ kind: "unsubscribe", messageId: m.id }, secret());
    const post = () =>
      oneClick.POST(
        new NextRequest("http://track.example.test/api/v1/t/u/x", {
          method: "POST",
          body: "List-Unsubscribe=One-Click",
          headers: { "content-type": "application/x-www-form-urlencoded" },
        }),
        ctx(token),
      );
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(200);
    expect((await prisma.suppression.findUniqueOrThrow({ where: { email: m.email } })).reason).toBe(
      "UNSUBSCRIBE",
    );
    expect(await prisma.event.count({ where: { messageId: m.id, type: "UNSUBSCRIBE" } })).toBe(1);

    // A new campaign to the same contact: the suppressed address is not even planned.
    const list = await prisma.contactList.create({ data: { name: `resend ${randomUUID()}` } });
    await prisma.listMembership.create({ data: { listId: list.id, contactId: m.contactId } });
    const again = await prisma.campaign.create({
      data: {
        name: "again",
        brandId: f.brand.id,
        templateId: f.campaign.templateId,
        listId: list.id,
        subject: "x",
        status: "SCHEDULED",
      },
    });
    expect(await planCampaign(prisma, again.id, new Date())).toBe(0);
  });

  it("GET on the one-click URL sends people to the confirmation page on the same host", async () => {
    const res = await oneClick.GET(get("/api/v1/t/u/abc"), ctx("abc.def-token"));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("http://track.example.test/u/abc.def-token");
  });

  it("an invalid unsubscribe token is a 404, not a silent success", async () => {
    const res = await oneClick.POST(
      new NextRequest("http://t.test/x", { method: "POST" }),
      ctx("forged.token-value"),
    );
    expect(res.status).toBe(404);
  });
});
