import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { redis } from "@/lib/redis";
import { campaignAction } from "@/server/campaigns/service";
import { MtaError, type InjectInput } from "@/server/mta/client";
import { formatUtcDay, utcDayStart } from "@/server/time";
import { pairKey, globalKey } from "./capacity";
import { runDispatchTick, type InjectJob } from "./dispatcher";
import { processInjectJob, requeueAbandoned, RetryableInjectError } from "./inject";
import { campaignStopKey, KILL_SWITCH_KEY } from "./stop-flags";

const now = new Date();
const day = formatUtcDay(now);
let seq = 0;

interface World {
  campaignId: string;
  pairIds: string[];
  contactEmails: string[];
  admin: { id: string; email: string; name: null; role: "ADMIN" };
  operator: { id: string; email: string; name: null; role: "OPERATOR" };
}

/** Brand, template, list of `recipients` contacts, pairs with a fixed daily cap, a SCHEDULED campaign. */
async function world(opts: {
  recipients: number;
  pairs: number;
  capPerPair: number;
}): Promise<World> {
  const tag = randomUUID().slice(0, 8);
  const brand = await prisma.brand.create({
    data: { slug: `b${tag}`, name: `Brand ${tag}`, fromName: "Brand" },
  });
  const plan = await prisma.warmupPlan.create({
    data: {
      name: `plan ${tag}`,
      stages: { create: [{ dayFrom: 1, dayTo: null, dailyCap: opts.capPerPair }] },
    },
  });
  const pairIds: string[] = [];
  for (let i = 0; i < opts.pairs; i++) {
    const domain = await prisma.sendingDomain.create({
      data: { name: `p${i}-${tag}.test`, status: "ACTIVE" },
    });
    const ip = await prisma.sendingIp.create({
      data: { address: `2001:db8::${tag.slice(0, 4)}:${i + 1}` },
    });
    const pair = await prisma.sendingPair.create({
      data: {
        number: 100_000 + ++seq * 10 + i,
        domainId: domain.id,
        ipId: ip.id,
        hostname: `mail.p${i}-${tag}.test`,
        brandId: brand.id,
        status: "ACTIVE",
        warmupPlanId: plan.id,
        warmupStartedOn: utcDayStart(now),
      },
    });
    pairIds.push(pair.id);
  }
  const template = await prisma.template.create({
    data: {
      name: "t",
      brandId: brand.id,
      html: '<p>Hi</p><a href="https://example.com/x">x</a>',
      text: "Hi",
      sizeBytes: 40,
    },
  });
  const list = await prisma.contactList.create({
    data: { name: `list ${tag}`, brandId: brand.id },
  });
  const contactEmails: string[] = [];
  for (let i = 0; i < opts.recipients; i++) {
    const contact = await prisma.contact.create({ data: { email: `r${i}-${tag}@example.com` } });
    await prisma.listMembership.create({ data: { listId: list.id, contactId: contact.id } });
    contactEmails.push(contact.email);
  }
  const admin = await prisma.user.create({
    data: { email: `admin-${tag}@company.test`, role: "ADMIN" },
  });
  const operator = await prisma.user.create({ data: { email: `op-${tag}@company.test` } });
  const campaign = await prisma.campaign.create({
    data: {
      name: `c ${tag}`,
      brandId: brand.id,
      templateId: template.id,
      listId: list.id,
      subject: "Hello",
      status: "SCHEDULED",
    },
  });
  return {
    campaignId: campaign.id,
    pairIds,
    contactEmails,
    admin: { id: admin.id, email: admin.email, name: null, role: "ADMIN" },
    operator: { id: operator.id, email: operator.email, name: null, role: "OPERATOR" },
  };
}

function harness() {
  const jobs: InjectJob[] = [];
  const injected: InjectInput[] = [];
  const deps = {
    tick: (globalDailyCap = 1_000_000) =>
      runDispatchTick({
        db: prisma,
        redis: redis(),
        enqueueInject: async (js) => void jobs.push(...js),
        globalDailyCap,
        now: () => now,
        chunkSize: 100,
      }),
    inject: (
      job: InjectJob,
      fake: (input: InjectInput) => Promise<void> = async (i) => void injected.push(i),
    ) =>
      processInjectJob(
        {
          db: prisma,
          redis: redis(),
          inject: fake,
          tokenSecret: "s".repeat(40),
          trackingBase: "https://track.{domain}",
        },
        job,
      ),
  };
  return { jobs, injected, ...deps };
}

/** Each tick serves every SENDING campaign in the test DB; tests only look at their own jobs. */
function jobOf(h: ReturnType<typeof harness>, w: World): InjectJob {
  const job = h.jobs.find((j) => j.campaignId === w.campaignId);
  if (!job) throw new Error("no inject job for this campaign");
  return job;
}

const statusCounts = async (campaignId: string) => {
  const rows = await prisma.message.groupBy({
    by: ["status"],
    where: { campaignId },
    _count: true,
  });
  return Object.fromEntries(rows.map((r) => [r.status, r._count]));
};

beforeEach(async () => {
  await redis().del(KILL_SWITCH_KEY);
});
afterEach(async () => {
  await redis().del(KILL_SWITCH_KEY);
});
afterAll(async () => {
  await prisma.$disconnect();
  redis().disconnect();
});

describe("dispatcher", () => {
  it("plans recipients without suppressed contacts, idempotently", async () => {
    const w = await world({ recipients: 5, pairs: 1, capPerPair: 100 });
    await prisma.suppression.create({
      data: { email: w.contactEmails[0] ?? "", reason: "UNSUBSCRIBE" },
    });
    const h = harness();
    const first = await h.tick();
    expect(first.started).toContain(w.campaignId);
    const campaign = await prisma.campaign.findUniqueOrThrow({
      where: { id: w.campaignId },
      include: { links: true },
    });
    expect(campaign).toMatchObject({ status: "SENDING", totalRecipients: 4 });
    expect(campaign.links.map((l) => l.url)).toEqual(["https://example.com/x"]);
    await h.tick();
    expect(await prisma.message.count({ where: { campaignId: w.campaignId } })).toBe(4);
  });

  it("never exceeds a pair's daily cap, and overflows to the other pair", async () => {
    const w = await world({ recipients: 10, pairs: 2, capPerPair: 3 });
    const h = harness();
    const tick = await h.tick();
    expect(tick.dispatched).toBe(6);
    expect(await statusCounts(w.campaignId)).toEqual({ DISPATCHED: 6, QUEUED: 4 });
    for (const pairId of w.pairIds) {
      expect(Number(await redis().get(pairKey(day, pairId)))).toBe(3);
      expect(await prisma.message.count({ where: { pairId, status: "DISPATCHED" } })).toBe(3);
    }
    expect((await h.tick()).dispatched).toBe(0); // caps reached for today
  });

  it("never exceeds the global daily cap", async () => {
    const w = await world({ recipients: 10, pairs: 2, capPerPair: 100 });
    const before = Number(await redis().get(globalKey(day)));
    const h = harness();
    const tick = await h.tick(before + 4);
    expect(tick.dispatched).toBe(4);
    expect((await statusCounts(w.campaignId)).QUEUED).toBe(6);
  });

  it("injects every dispatched message, records INJECTED events and completes the campaign", async () => {
    const w = await world({ recipients: 7, pairs: 2, capPerPair: 100 });
    const h = harness();
    await h.tick();
    for (const job of h.jobs.filter((j) => j.campaignId === w.campaignId)) await h.inject(job);
    expect(h.injected).toHaveLength(7);
    expect(new Set(h.injected.map((i) => i.to))).toEqual(new Set(w.contactEmails));
    expect(h.injected.every((i) => /^bounces@bounce\.p\d-/.test(i.envelopeFrom))).toBe(true);
    expect(await statusCounts(w.campaignId)).toEqual({ INJECTED: 7 });
    expect(
      await prisma.event.count({ where: { campaignId: w.campaignId, type: "INJECTED" } }),
    ).toBe(7);

    const done = await h.tick();
    expect(done.completed).toContain(w.campaignId);
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: w.campaignId } })).status).toBe(
      "COMPLETED",
    );
  });

  it("re-checks suppression at inject time and gives the capacity back", async () => {
    const w = await world({ recipients: 3, pairs: 1, capPerPair: 100 });
    const h = harness();
    await h.tick();
    await prisma.suppression.create({
      data: { email: w.contactEmails[1] ?? "", reason: "UNSUBSCRIBE" },
    });
    const result = await h.inject(jobOf(h, w));
    expect(result).toMatchObject({ injected: 2, skipped: 1 });
    expect(h.injected.map((i) => i.to)).not.toContain(w.contactEmails[1]);
    expect(Number(await redis().get(pairKey(day, w.pairIds[0] ?? "")))).toBe(2);
  });
});

describe("stopping", () => {
  it("kill switch: the dispatcher halts and injectors send nothing", async () => {
    const w = await world({ recipients: 4, pairs: 1, capPerPair: 100 });
    const h = harness();
    await h.tick();
    await redis().set(KILL_SWITCH_KEY, "1");
    expect((await h.tick()).halted).toBe(true);
    const result = await h.inject(jobOf(h, w));
    expect(result).toMatchObject({ injected: 0, requeued: 4, stopReason: "kill switch" });
    expect(h.injected).toHaveLength(0);
    expect(await statusCounts(w.campaignId)).toEqual({ QUEUED: 4 });
    expect(Number(await redis().get(pairKey(day, w.pairIds[0] ?? "")))).toBe(0);
  });

  it("pause takes effect within the batch being injected", async () => {
    const w = await world({ recipients: 6, pairs: 1, capPerPair: 100 });
    const h = harness();
    await h.tick();
    let sent = 0;
    const result = await h.inject(jobOf(h, w), async () => {
      sent++;
      if (sent === 2) await redis().set(campaignStopKey(w.campaignId), "PAUSED");
    });
    expect(result).toMatchObject({ injected: 2, requeued: 4, stopReason: "campaign paused" });
    await redis().del(campaignStopKey(w.campaignId));
  });

  it("an MTA outage keeps messages DISPATCHED for the retry; giving up returns them to the queue", async () => {
    const w = await world({ recipients: 3, pairs: 1, capPerPair: 100 });
    const h = harness();
    await h.tick();
    const job = jobOf(h, w);
    await expect(
      h.inject(job, async () => {
        throw new MtaError("down", true, 503);
      }),
    ).rejects.toBeInstanceOf(RetryableInjectError);
    expect(await statusCounts(w.campaignId)).toEqual({ DISPATCHED: 3 });
    expect(await requeueAbandoned(prisma, redis(), job)).toBe(3);
    expect(await statusCounts(w.campaignId)).toEqual({ QUEUED: 3 });
  });

  it("a permanent MTA rejection fails only that message", async () => {
    const w = await world({ recipients: 2, pairs: 1, capPerPair: 100 });
    const h = harness();
    await h.tick();
    let first = true;
    const result = await h.inject(jobOf(h, w), async () => {
      if (first) {
        first = false;
        throw new MtaError("rejected", false, 400);
      }
    });
    expect(result).toMatchObject({ injected: 1, failed: 1 });
    expect(await statusCounts(w.campaignId)).toEqual({ FAILED: 1, INJECTED: 1 });
  });
});

describe("approval (D6)", () => {
  const deps = () => ({
    db: prisma,
    redis: redis(),
    mta: { url: "http://127.0.0.1:1", user: "x", password: "x".repeat(16), timeoutMs: 200 },
  });

  it("operator campaigns over the threshold wait for an admin", async () => {
    const w = await world({ recipients: 3, pairs: 1, capPerPair: 100 });
    await prisma.campaign.update({ where: { id: w.campaignId }, data: { status: "DRAFT" } });
    await prisma.appSetting.upsert({
      where: { key: "campaign.approval" },
      update: { value: { enabled: true, threshold: 2 } },
      create: { key: "campaign.approval", value: { enabled: true, threshold: 2 } },
    });
    const op = { user: w.operator, ip: "t" };
    expect((await campaignAction(deps(), op, w.campaignId, "schedule")).status).toBe(
      "PENDING_APPROVAL",
    );
    await expect(campaignAction(deps(), op, w.campaignId, "approve")).rejects.toMatchObject({
      status: 403,
    });
    const approved = await campaignAction(
      deps(),
      { user: w.admin, ip: "t" },
      w.campaignId,
      "approve",
    );
    expect(approved).toMatchObject({ status: "SCHEDULED", approvedById: w.admin.id });
  });

  it("admins skip approval; disabling approval lets operators schedule directly", async () => {
    const w = await world({ recipients: 3, pairs: 1, capPerPair: 100 });
    await prisma.campaign.update({ where: { id: w.campaignId }, data: { status: "DRAFT" } });
    expect(
      (await campaignAction(deps(), { user: w.admin, ip: "t" }, w.campaignId, "schedule")).status,
    ).toBe("SCHEDULED");
    await prisma.appSetting.update({
      where: { key: "campaign.approval" },
      data: { value: { enabled: false, threshold: 2 } },
    });
    await prisma.campaign.update({ where: { id: w.campaignId }, data: { status: "DRAFT" } });
    expect(
      (await campaignAction(deps(), { user: w.operator, ip: "t" }, w.campaignId, "schedule"))
        .status,
    ).toBe("SCHEDULED");
  });

  it("pause sets the stop flag (even if the MTA is unreachable) and resume clears it", async () => {
    const w = await world({ recipients: 2, pairs: 1, capPerPair: 100 });
    const admin = { user: w.admin, ip: "t" };
    expect((await campaignAction(deps(), admin, w.campaignId, "pause")).status).toBe("PAUSED");
    expect(await redis().get(campaignStopKey(w.campaignId))).toBe("PAUSED");
    expect((await campaignAction(deps(), admin, w.campaignId, "resume")).status).toBe("SCHEDULED");
    expect(await redis().get(campaignStopKey(w.campaignId))).toBeNull();
  });
});
