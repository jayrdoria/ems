/**
 * Background worker (own Compose service, same image as the app — D4).
 * - imports:     CSV imports (phase 5)
 * - maintenance: rollups, event partitions, retention, blocklists, watchdog on a schedule (ADR-0006)
 * - probe:       every pair's KumoProxy once a minute (ADR-0008), when PAIR_PROBE_ENABLED
 */
import { Queue, Worker, type Job } from "bullmq";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { runDispatchTick } from "@/server/dispatch/dispatcher";
import { processInjectJob, requeueAbandoned } from "@/server/dispatch/inject";
import { processMtaBatch } from "@/server/events/ingest";
import { processTrackingHit } from "@/server/events/tracking";
import { processImport } from "@/server/import/process";
import { injectMessage } from "@/server/mta/client";
import { redis } from "@/lib/redis";
import { ensureEventPartitions } from "@/server/jobs/event-partitions";
import { deleteExpiredMessages, dropExpiredEventPartitions } from "@/server/jobs/retention";
import { rollupDays } from "@/server/jobs/rollup";
import {
  bullConnection,
  enqueueInjectJobs,
  importJobData,
  injectJobData,
  INJECT_JOB_OPTIONS,
  MAINTENANCE_JOBS,
  QUEUE,
  mtaEventsJobData,
  trackingJobData,
  type MaintenanceJob,
} from "@/server/queue/queues";
import { addUtcDays, formatUtcDay, utcDayStart } from "@/server/time";
import { runHealthSnapshot } from "@/server/warmup/snapshot";
import { notify } from "@/server/alerts/alerts";
import { runBlocklistCheck } from "@/server/health/blocklist";
import {
  markInjected,
  markReportReceived,
  readFirstUnreported,
  watchdogAlerts,
} from "@/server/health/watchdog";
import { proxyAuthFromEnv, runPairProbe } from "@/server/pairs/probe";

/** Cron patterns are UTC (the worker container runs in UTC). */
const SCHEDULES: Record<MaintenanceJob, string> = {
  partitions: "5 0 * * *", // 00:05 daily: keep 2 months of partitions ahead
  rollup: "20 0 * * *", // 00:20 daily: finalize yesterday (and the day before, for late events)
  "rollup-today": "*/5 * * * *", // every 5 min: keep today's dashboard numbers fresh
  "health-snapshot": "30 0 * * *", // 00:30 daily: yesterday's pair health + warmup gates
  retention: "0 3 * * *", // 03:00 daily: drop old partitions, delete old messages
  blocklist: "25 0 * * *", // 00:25 daily: blocklist status feeds the 00:30 warmup gates
  watchdog: "*/5 * * * *", // every 5 min: silent MTA reports, inject backlog
};

let injectStats: Queue | null = null;
/** One shared handle for reading the inject backlog (a new Queue per run would leak connections). */
const injectQueueForStats = () =>
  (injectStats ??= new Queue(QUEUE.inject, { connection: bullConnection() }));

const mtaConfig = () => {
  const config = env();
  return {
    url: config.MTA_INJECT_URL,
    user: config.MTA_INJECT_USER,
    password: config.MTA_INJECT_PASSWORD,
  };
};

async function runMaintenance(job: Job): Promise<unknown> {
  const config = env();
  const today = utcDayStart(new Date());
  switch (job.name as MaintenanceJob) {
    case "partitions":
      return { created: await ensureEventPartitions(prisma, { monthsAhead: 2 }) };
    case "rollup":
      return { rows: await rollupDays(prisma, [addUtcDays(today, -2), addUtcDays(today, -1)]) };
    case "rollup-today":
      return { rows: await rollupDays(prisma, [today]) };
    case "health-snapshot":
      return {
        results: await runHealthSnapshot(
          { db: prisma, redis: redis(), mta: mtaConfig() },
          formatUtcDay(addUtcDays(today, -1)),
        ),
      };
    case "blocklist":
      return {
        results: await runBlocklistCheck({ db: prisma }, formatUtcDay(addUtcDays(today, -1))),
      };
    case "watchdog": {
      const alerts = watchdogAlerts({
        now: Date.now(),
        firstUnreported: await readFirstUnreported(redis()),
        injectBacklog: await injectQueueForStats()
          .getWaitingCount()
          .catch(() => 0),
      });
      for (const alert of alerts) await notify(alert);
      return { alerts: alerts.map((a) => a.key) };
    }
    case "retention": {
      const partitions = await dropExpiredEventPartitions(prisma, {
        retentionDays: config.EVENT_RETENTION_DAYS,
      });
      const messages = await deleteExpiredMessages(prisma, {
        retentionMonths: config.MESSAGE_RETENTION_MONTHS,
      });
      return { ...partitions, messages };
    }
    default:
      throw new Error(`Unknown maintenance job ${job.name}`);
  }
}

async function main(): Promise<void> {
  const config = env(); // fail fast on bad config
  const connection = bullConnection();

  const imports = new Worker(
    QUEUE.imports,
    async (job) => processImport(prisma, importJobData.parse(job.data).importJobId),
    { connection, concurrency: 2 },
  );

  const maintenanceQueue = new Queue(QUEUE.maintenance, { connection });
  for (const name of MAINTENANCE_JOBS) {
    await maintenanceQueue.upsertJobScheduler(
      name,
      { pattern: SCHEDULES[name], tz: "UTC" },
      { name, opts: { removeOnComplete: 50, removeOnFail: 100 } },
    );
  }
  const maintenance = new Worker(QUEUE.maintenance, runMaintenance, { connection, concurrency: 1 });

  // Dispatcher: one tick at a time (concurrency 1), every DISPATCH_INTERVAL_MS.
  const dispatchQueue = new Queue(QUEUE.dispatch, { connection });
  await dispatchQueue.upsertJobScheduler(
    "dispatch",
    { every: config.DISPATCH_INTERVAL_MS },
    { name: "tick", opts: { removeOnComplete: 20, removeOnFail: 50 } },
  );
  const dispatch = new Worker(
    QUEUE.dispatch,
    async () =>
      runDispatchTick({
        db: prisma,
        redis: redis(),
        enqueueInject: enqueueInjectJobs,
        globalDailyCap: config.GLOBAL_DAILY_SEND_CAP,
      }),
    { connection, concurrency: 1 },
  );

  // Injectors: many jobs in parallel, one HTTP request per message (D10 B).
  const mta = mtaConfig();
  const inject = new Worker(
    QUEUE.inject,
    async (job) =>
      processInjectJob(
        {
          db: prisma,
          redis: redis(),
          inject: (input) => injectMessage(mta, input),
          tokenSecret: config.TOKEN_SIGNING_SECRET,
          trackingBase: config.TRACKING_BASE_URL,
        },
        injectJobData.parse(job.data),
      ),
    { connection, concurrency: config.INJECT_CONCURRENCY },
  );
  inject.on("completed", (_job, result: { injected?: number } | undefined) => {
    if (result?.injected) void markInjected(redis()).catch(() => undefined);
  });
  inject.on("failed", (job, err) => {
    if (!job || job.attemptsMade < INJECT_JOB_OPTIONS.attempts) return;
    // Out of retries (MTA down ~10 min): hand the messages back to the dispatcher.
    void requeueAbandoned(prisma, redis(), injectJobData.parse(job.data))
      .then((n) =>
        logger.warn("inject job abandoned; messages requeued", { id: job.id, requeued: n, err }),
      )
      .catch((e: unknown) =>
        logger.error("requeue after failed inject job failed", { id: job.id, err: e }),
      );
  });

  // Events (ADR-0004): KumoMTA log batches and tracking hits, idempotent and retried on failure.
  const mtaEvents = new Worker(
    QUEUE.mtaEvents,
    async (job) =>
      processMtaBatch(
        { db: prisma, redis: redis(), mta },
        mtaEventsJobData.parse(job.data).records,
      ),
    { connection, concurrency: 4 },
  );
  mtaEvents.on("completed", () => void markReportReceived(redis()).catch(() => undefined));
  const tracking = new Worker(
    QUEUE.tracking,
    async (job) =>
      processTrackingHit({ db: prisma, redis: redis() }, trackingJobData.parse(job.data)),
    { connection, concurrency: 8 },
  );

  // Pair probe (ADR-0008): off locally, where seed pairs use TEST-NET IPs nobody answers on.
  const probeQueue = new Queue(QUEUE.probe, { connection });
  let probe: Worker | null = null;
  if (config.PAIR_PROBE_ENABLED) {
    await probeQueue.upsertJobScheduler(
      "probe",
      { every: 60_000 },
      { name: "probe", opts: { removeOnComplete: 20, removeOnFail: 50 } },
    );
    probe = new Worker(
      QUEUE.probe,
      async () =>
        runPairProbe({
          db: prisma,
          redis: redis(),
          mta,
          proxyAddress: config.KUMO_PROXY_ADDRESS,
          auth: proxyAuthFromEnv(config),
        }),
      { connection, concurrency: 1 },
    );
    probe.on("failed", (job, err) => logger.error("pair probe failed", { id: job?.id, err }));
  } else {
    await probeQueue.removeJobScheduler("probe");
  }

  for (const worker of [imports, maintenance, inject, mtaEvents]) {
    worker.on("completed", (job, result) =>
      logger.info("job completed", { queue: worker.name, job: job.name, id: job.id, result }),
    );
    worker.on("failed", (job, err) =>
      logger.error("job failed", { queue: worker.name, job: job?.name, id: job?.id, err }),
    );
  }
  logger.info("worker started", {
    queues: Object.values(QUEUE),
    injectConcurrency: config.INJECT_CONCURRENCY,
  });

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info("worker stopping", { signal });
    await Promise.allSettled([
      imports.close(),
      maintenance.close(),
      maintenanceQueue.close(),
      dispatch.close(),
      dispatchQueue.close(),
      inject.close(),
      mtaEvents.close(),
      tracking.close(),
      probe?.close(),
      injectStats?.close(),
      probeQueue.close(),
    ]);
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err: unknown) => {
  logger.error("worker crashed", { err });
  process.exit(1);
});
