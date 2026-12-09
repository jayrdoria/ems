import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { redis } from "@/lib/redis";
import { audit } from "@/server/audit";
import { listAuditLog } from "@/server/audit-log/service";
import { usage } from "@/server/dispatch/capacity";
import { formatUtcDay, utcDayStart } from "@/server/time";
import { campaignChecklist } from "./checklist";

const now = new Date();

/** A draft campaign: 5 list members (1 suppressed, 1 invalid), one verified + one unverified pair. */
async function draftWorld(opts: { html?: string; scheduledAt?: Date } = {}) {
  const tag = randomUUID().slice(0, 8);
  const brand = await prisma.brand.create({
    data: { slug: `cl${tag}`, name: `Brand ${tag}`, fromName: "Brand" },
  });
  const plan = await prisma.warmupPlan.create({
    data: {
      name: `cl plan ${tag}`,
      stages: { create: [{ dayFrom: 1, dayTo: null, dailyCap: 10 }] },
    },
  });
  for (const [i, status] of (["ACTIVE", "PENDING_DNS"] as const).entries()) {
    const domain = await prisma.sendingDomain.create({
      data: { name: `cl${i}-${tag}.test`, status },
    });
    const ip = await prisma.sendingIp.create({
      data: { address: `2001:db8:c::${tag.slice(0, 4)}:${i + 1}` },
    });
    await prisma.sendingPair.create({
      data: {
        number: 500_000 + parseInt(tag.slice(0, 5), 16) * 2 + i,
        domainId: domain.id,
        ipId: ip.id,
        hostname: `mail.cl${i}-${tag}.test`,
        brandId: brand.id,
        status: "ACTIVE",
        warmupPlanId: plan.id,
        warmupStartedOn: utcDayStart(now),
      },
    });
  }
  const template = await prisma.template.create({
    data: {
      name: "t",
      brandId: brand.id,
      html: opts.html ?? "<p>Hi {{first_name}}</p>",
      text: "Hi",
      sizeBytes: 20,
    },
  });
  const list = await prisma.contactList.create({ data: { name: `cl list ${tag}` } });
  for (let i = 0; i < 5; i++) {
    const contact = await prisma.contact.create({
      data: { email: `cl${i}-${tag}@example.com`, status: i === 4 ? "INVALID" : "ACTIVE" },
    });
    await prisma.listMembership.create({ data: { listId: list.id, contactId: contact.id } });
  }
  await prisma.suppression.create({ data: { email: `cl3-${tag}@example.com`, reason: "MANUAL" } });
  const campaign = await prisma.campaign.create({
    data: {
      name: `cl ${tag}`,
      brandId: brand.id,
      templateId: template.id,
      listId: list.id,
      subject: "Hello",
      scheduledAt: opts.scheduledAt ?? null,
    },
  });
  const operator = {
    id: randomUUID(),
    email: `op-${tag}@company.test`,
    name: null,
    role: "OPERATOR" as const,
  };
  return { campaignId: campaign.id, operator };
}

const deps = (globalDailyCap = 1_000_000) => ({ db: prisma, redis: redis(), globalDailyCap });
const item = (c: Awaited<ReturnType<typeof campaignChecklist>>, key: string) =>
  c.items.find((i) => i.key === key);

describe("campaign pre-send checklist", () => {
  it("counts sendable recipients and explains what suppression removed", async () => {
    const w = await draftWorld();
    const c = await campaignChecklist(deps(), w.operator, w.campaignId, now);
    expect(c.recipients).toBe(3);
    expect(item(c, "recipients")?.status).toBe("ok");
    expect(item(c, "suppression")?.detail).toContain("2 of 5");
    expect(c.needsApproval).toBe(false); // default threshold 10,000
    expect(c.ready).toBe(true);
  });

  it("warns about unverified domains but passes with one verified pair", async () => {
    const w = await draftWorld();
    const auth = item(await campaignChecklist(deps(), w.operator, w.campaignId, now), "auth");
    expect(auth?.status).toBe("warn");
    expect(auth?.detail).toContain("Not verified");
  });

  it("notes the appended unsubscribe footer when the template has no tag", async () => {
    const w = await draftWorld();
    const c = await campaignChecklist(deps(), w.operator, w.campaignId, now);
    expect(item(c, "unsubscribe")?.detail).toContain("a footer with an unsubscribe link");
    const tagged = await draftWorld({ html: '<p>x <a href="{{unsubscribe_url}}">u</a></p>' });
    const c2 = await campaignChecklist(deps(), tagged.operator, tagged.campaignId, now);
    expect(item(c2, "unsubscribe")?.detail).toContain("contains {{unsubscribe_url}}");
  });

  it("warns when today's capacity is smaller than the audience", async () => {
    const w = await draftWorld();
    const roomy = await campaignChecklist(deps(), w.operator, w.campaignId, now);
    expect(item(roomy, "capacity")?.status).toBe("ok");
    // Other test files reserve global capacity today: leave exactly 2 messages of room.
    const { global } = await usage(redis(), formatUtcDay(now), []);
    const tight = await campaignChecklist(deps(global + 2), w.operator, w.campaignId, now);
    expect(item(tight, "capacity")?.status).toBe("warn");
    expect(tight.capacity.headroomToday).toBe(2);
  });

  it("blocks a schedule in the past", async () => {
    const w = await draftWorld({ scheduledAt: new Date(now.getTime() - 3_600_000) });
    const c = await campaignChecklist(deps(), w.operator, w.campaignId, now);
    expect(item(c, "sending")?.status).toBe("fail");
    expect(c.ready).toBe(false);
  });
});

describe("audit log listing", () => {
  it("filters by action prefix and pages newest first", async () => {
    const prefix = `test${randomUUID().slice(0, 6)}.`;
    for (let i = 0; i < 3; i++) {
      await audit(prisma, { action: `${prefix}e${i}`, entityType: "test", entityId: String(i) });
    }
    const first = await listAuditLog(prisma, { action: prefix, limit: 2 });
    expect(first.entries.map((e) => e.action)).toEqual([`${prefix}e2`, `${prefix}e1`]);
    expect(first.nextBefore).not.toBeNull();
    const second = await listAuditLog(prisma, {
      action: prefix,
      limit: 2,
      before: first.nextBefore ?? undefined,
    });
    expect(second.entries.map((e) => e.action)).toEqual([`${prefix}e0`]);
    expect(second.nextBefore).toBeNull();
    expect(typeof first.entries[0]?.id).toBe("string");
  });
});
