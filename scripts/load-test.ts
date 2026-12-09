/**
 * Load test against the running dev stack (phase 14). Recipients are `load-…@load.example.com`
 * (the mock receiver accepts them without copying to Mailpit).
 *
 *   docker compose exec -T app pnpm load-test --recipients 300000            # D10-B (EMS path)
 *   docker compose exec -T app pnpm load-test --recipients 50000 --mode a    # D10-A prototype
 *
 * Mode b: a real EMS campaign: list → dispatcher → injectors (one message per request)
 *   → KumoMTA → mock receiver → log webhook → events. The eligible pairs are switched to a
 *   temporary one-stage warmup plan with room for the run (capOverride can only lower a cap)
 *   and switched back afterwards; GLOBAL_DAILY_SEND_CAP (worker env) must have room.
 * Mode a: prototype of D10 option A: batches of recipients per inject request, rendered by
 *   KumoMTA's templating (per-recipient substitutions). Bypasses EMS entirely (no messages,
 *   no tracking), so it measures the MTA path only.
 *
 * Prints progress every 10 s and a JSON result line (also written to tests/load/results/).
 */
import { cliArgs } from "@/lib/cli-args";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { cpus, totalmem } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { Queue } from "bullmq";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { redis } from "@/lib/redis";
import { campaignDeps, mtaConfig } from "@/server/campaigns/deps";
import { campaignAction, createCampaign } from "@/server/campaigns/service";
import { usage } from "@/server/dispatch/capacity";
import { bullConnection, QUEUE } from "@/server/queue/queues";
import { healthKey, readHealth } from "@/server/events/health";
import { formatUtcDay } from "@/server/time";

const MOCK = process.env.LOAD_MOCK_URL ?? "http://mock-receiver:8090";
const FINAL = ["DELIVERED", "BOUNCED_HARD", "BOUNCED_SOFT", "FAILED", "SKIPPED"];

const { values } = parseArgs({
  args: cliArgs(),
  options: {
    recipients: { type: "string", default: "10000" },
    mode: { type: "string", default: "b" },
    "timeout-min": { type: "string", default: "120" },
    "batch-size": { type: "string", default: "500" },
    concurrency: { type: "string", default: "4" },
    /** Dev only: clear today's live health counters (synthetic test complaints/bounces). */
    "reset-health": { type: "boolean", default: false },
  },
});
const N = Number(values.recipients);
const MODE = values.mode === "a" ? "a" : "b";
const TIMEOUT_MS = Number(values["timeout-min"]) * 60_000;
let stopRequested = false;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mockAccepted = async () =>
  ((await (await fetch(`${MOCK}/stats`)).json()) as { accepted: number }).accepted;

async function dbSample() {
  const [row] = await prisma.$queryRaw<{ active: bigint; commits: bigint }[]>`
    SELECT (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND state = 'active') AS active,
           (SELECT xact_commit FROM pg_stat_database WHERE datname = current_database()) AS commits`;
  return { active: Number(row?.active ?? 0), commits: Number(row?.commits ?? 0) };
}

async function activePairs() {
  return prisma.sendingPair.findMany({
    where: { status: "ACTIVE", domain: { status: "ACTIVE" } },
    orderBy: { number: "asc" },
    include: { domain: true, warmupPlan: { include: { stages: true } } },
  });
}

async function modeB(tag: string) {
  const pairs = await activePairs();
  if (!pairs.length) throw new Error("No ACTIVE pair with an ACTIVE domain");
  const brandId = pairs[0]?.brandId ?? (await prisma.brand.findFirstOrThrow()).id;
  const eligible = pairs.filter((p) => p.brandId === null || p.brandId === brandId);
  const day = formatUtcDay(new Date());
  const used = await usage(
    redis(),
    day,
    eligible.map((p) => p.id),
  );
  // Today's complaints from smoke/e2e tests can push a pair over the auto-pause threshold
  // once the load test adds volume (the safety net working as designed, but not a load result).
  for (const p of eligible) {
    if (values["reset-health"]) {
      if (env().NODE_ENV === "production")
        throw new Error("--reset-health is for the dev stack only");
      await redis().del(healthKey(day, p.id));
    } else {
      const h = await readHealth(redis(), day, p.id);
      if (h.complaint > 0 || h.bounce_hard > 0) {
        console.warn(
          `pair ${p.number} already has ${h.complaint} complaints / ${h.bounce_hard} hard bounces today; it may auto-pause during the run (use --reset-health on the dev stack)`,
        );
      }
    }
  }
  const globalCap = env().GLOBAL_DAILY_SEND_CAP;
  if (used.global + N > globalCap) {
    throw new Error(
      `GLOBAL_DAILY_SEND_CAP ${globalCap} has room for ${globalCap - used.global} today, the test needs ${N}. Raise it in .env for the run (dev only) and restart the worker.`,
    );
  }

  const admin = await prisma.user.upsert({
    where: { email: "load.test@example.test" },
    update: { role: "ADMIN", isActive: true },
    create: { email: "load.test@example.test", name: "Load test", role: "ADMIN" },
  });
  const actor = {
    user: { id: admin.id, email: admin.email, name: admin.name, role: admin.role },
    ip: "127.0.0.1",
  };

  console.info(`creating ${N} contacts…`);
  const list = await prisma.contactList.create({ data: { name: `Load ${tag}` } });
  await prisma.$executeRaw`
    INSERT INTO contact (id, email, first_name, updated_at)
    SELECT uuidv7(), 'load-' || g || '-' || ${tag} || '@load.example.com', 'Load', now()
    FROM generate_series(1, ${N}::int) g`;
  await prisma.$executeRaw`
    INSERT INTO list_membership (list_id, contact_id)
    SELECT ${list.id}::uuid, id FROM contact WHERE email LIKE ${`load-%-${tag}@load.example.com`}`;
  const template = await prisma.template.create({
    data: {
      name: `Load ${tag}`,
      brandId,
      source: "MANUAL",
      html: `<html><body><p>Hello {{first_name|there}}</p><p><a href="https://example.com/offer">Offer</a></p><p>${"Lorem ipsum dolor sit amet. ".repeat(40)}</p><p><a href="{{unsubscribe_url}}">Unsubscribe</a></p></body></html>`,
      text: "Hello",
      sizeBytes: 2_000,
    },
  });

  // Room for the whole run: a temporary plan whose single stage covers any warmup day.
  const maxUsed = Math.max(0, ...eligible.map((p) => used.pairs.get(p.id) ?? 0));
  const plan = await prisma.warmupPlan.create({
    data: {
      name: `Load test ${tag}`,
      stages: {
        create: [
          { dayFrom: 1, dayTo: null, dailyCap: maxUsed + Math.ceil(N / eligible.length) + 100 },
        ],
      },
    },
  });
  const saved = eligible.map((p) => ({
    id: p.id,
    warmupPlanId: p.warmupPlanId,
    capOverride: p.capOverride,
  }));
  await prisma.sendingPair.updateMany({
    where: { id: { in: eligible.map((p) => p.id) } },
    data: { warmupPlanId: plan.id, capOverride: null },
  });

  try {
    const campaign = await createCampaign(prisma, actor, {
      name: `Load ${tag}`,
      brandId,
      templateId: template.id,
      listId: list.id,
      subject: `Load test ${tag}`,
      trackOpens: true,
      trackClicks: true,
    });
    const injectQueue = new Queue(QUEUE.inject, { connection: bullConnection() });
    const eventsQueue = new Queue(QUEUE.mtaEvents, { connection: bullConnection() });
    const mock0 = await mockAccepted();
    const db0 = await dbSample();
    const started = Date.now();
    await campaignAction(campaignDeps(), actor, campaign.id, "schedule");

    let peakInject = 0;
    let peakEvents = 0;
    let peakDbActive = 0;
    let allInjectedAt: number | null = null;
    let allAcceptedAt: number | null = null;
    let lastCommits = db0.commits;
    let lastT = started;
    let maxTps = 0;
    let counts: Record<string, number> = {};
    for (;;) {
      for (let i = 0; i < 10 && !stopRequested; i++) await sleep(1_000);
      const rows = await prisma.$queryRaw<{ status: string; n: bigint }[]>`
        SELECT status::text, count(*) AS n FROM message WHERE campaign_id = ${campaign.id}::uuid GROUP BY status`;
      counts = Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      const final = FINAL.reduce((a, s) => a + (counts[s] ?? 0), 0);
      const injected = total - (counts.QUEUED ?? 0) - (counts.DISPATCHED ?? 0);
      const accepted = (await mockAccepted()) - mock0;
      const iq = await injectQueue.getJobCounts("waiting", "active", "delayed");
      const eq = await eventsQueue.getJobCounts("waiting", "active", "delayed");
      const db = await dbSample();
      const now = Date.now();
      const tps = (db.commits - lastCommits) / ((now - lastT) / 1000);
      lastCommits = db.commits;
      lastT = now;
      maxTps = Math.max(maxTps, tps);
      peakInject = Math.max(peakInject, (iq.waiting ?? 0) + (iq.delayed ?? 0));
      peakEvents = Math.max(peakEvents, (eq.waiting ?? 0) + (eq.delayed ?? 0));
      peakDbActive = Math.max(peakDbActive, db.active);
      if (allInjectedAt === null && total === N && injected === N) allInjectedAt = now;
      if (allAcceptedAt === null && accepted >= N) allAcceptedAt = now;
      const s = Math.round((now - started) / 1000);
      console.info(
        `${s}s planned ${total} injected ${injected} accepted ${accepted} final ${final} | inject q ${iq.waiting}+${iq.active} events q ${eq.waiting}+${eq.active} | db active ${db.active} tps ${Math.round(tps)}`,
      );
      if (final >= N || now - started > TIMEOUT_MS || stopRequested) break;
    }
    const finishedAt = Date.now();
    await injectQueue.close();
    await eventsQueue.close();
    const secs = (t: number | null) => (t === null ? null : Math.round((t - started) / 1000));
    return {
      campaignId: campaign.id,
      counts,
      injectSeconds: secs(allInjectedAt),
      acceptedSeconds: secs(allAcceptedAt),
      endToEndSeconds: secs(finishedAt),
      completed: FINAL.reduce((a, s) => a + (counts[s] ?? 0), 0) >= N,
      peakInjectQueue: peakInject,
      peakEventsQueue: peakEvents,
      peakDbActiveConnections: peakDbActive,
      peakDbCommitsPerSecond: Math.round(maxTps),
    };
  } finally {
    for (const s of saved) {
      await prisma.sendingPair.update({
        where: { id: s.id },
        data: { warmupPlanId: s.warmupPlanId, capOverride: s.capOverride },
      });
    }
    await prisma.warmupPlan.delete({ where: { id: plan.id } });
  }
}

/** D10-A prototype: KumoMTA renders the message per recipient from one template per request. */
async function modeA(tag: string) {
  const pairs = await activePairs();
  const mta = mtaConfig();
  const batch = Number(values["batch-size"]);
  const concurrency = Number(values.concurrency);
  const auth = `Basic ${Buffer.from(`${mta.user}:${mta.password}`).toString("base64")}`;
  const mock0 = await mockAccepted();
  const started = Date.now();
  let next = 0;
  let requests = 0;
  let failed = 0;

  async function worker() {
    for (;;) {
      const from = next;
      next += batch;
      if (from >= N) return;
      const pair = pairs[(from / batch) % pairs.length];
      if (!pair) throw new Error("No ACTIVE pair");
      const recipients = Array.from({ length: Math.min(batch, N - from) }, (_, i) => ({
        email: `load-a${from + i}-${tag}@load.example.com`,
        substitutions: { first_name: `Load ${from + i}` },
      }));
      const res = await fetch(`${mta.url.replace(/\/+$/, "")}/api/inject/v1`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: auth },
        body: JSON.stringify({
          envelope_sender: `bounce@bounce.${pair.domain.name}`,
          template_dialect: "Jinja",
          content: {
            from: { email: `news@${pair.domain.name}`, name: "Load" },
            subject: `Load A ${tag}`,
            text_body: "Hello {{ first_name }}",
            html_body: `<p>Hello {{ first_name }}</p><p>${"Lorem ipsum dolor sit amet. ".repeat(40)}</p>`,
            headers: { "X-Tenant": `pair-${pair.number}`, "X-Campaign": `load-a-${tag}` },
          },
          recipients,
        }),
      });
      requests++;
      if (!res.ok) {
        failed += recipients.length;
        if (failed <= batch) console.error(`inject failed ${res.status}: ${await res.text()}`);
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  const injectedAt = Date.now();
  let accepted = 0;
  while (Date.now() - started < TIMEOUT_MS) {
    accepted = (await mockAccepted()) - mock0;
    console.info(`${Math.round((Date.now() - started) / 1000)}s accepted ${accepted}/${N}`);
    if (accepted >= N - failed) break;
    await sleep(5_000);
  }
  return {
    requests,
    failedRecipients: failed,
    injectSeconds: Math.round((injectedAt - started) / 1000),
    acceptedSeconds: Math.round((Date.now() - started) / 1000),
    accepted,
  };
}

async function main(): Promise<void> {
  const tag = randomUUID().slice(0, 8);
  console.info(`load test mode ${MODE.toUpperCase()}, ${N} recipients, tag ${tag}`);
  const result = MODE === "a" ? await modeA(tag) : await modeB(tag);
  const record = {
    mode: MODE,
    recipients: N,
    tag,
    at: new Date().toISOString(),
    host: { cpus: cpus().length, memGb: Math.round(totalmem() / 2 ** 30) },
    injectConcurrency: env().INJECT_CONCURRENCY,
    ...result,
  };
  console.info(`\nRESULT ${JSON.stringify(record)}`);
  const dir = path.join(process.cwd(), "tests", "load", "results");
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, `${record.at.replace(/[:.]/g, "-")}-${MODE}-${N}.json`),
    `${JSON.stringify(record, null, 2)}\n`,
  );
}

// A killed run must still give the pairs their real plans back (see modeB's finally).
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    console.error(`${signal}: stopping; restoring pairs…`);
    stopRequested = true;
  });
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    redis().disconnect();
  });
