import { Queue, type ConnectionOptions } from "bullmq";
import { z } from "zod";
import { env } from "@/lib/env";
import type { TrackingHit } from "@/server/events/tracking";

export { trackingHit as trackingJobData } from "@/server/events/tracking";

/** BullMQ needs maxRetriesPerRequest: null on worker connections; queues use the same options. */
export function bullConnection(): ConnectionOptions {
  const url = new URL(env().REDIS_URL);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db: Number(url.pathname.slice(1) || 0),
    ...(url.protocol === "rediss:" ? { tls: {} } : {}),
    maxRetriesPerRequest: null,
  };
}

export const QUEUE = {
  imports: "imports",
  maintenance: "maintenance",
  mtaEvents: "mta-events",
  tracking: "tracking",
  dispatch: "dispatch",
  inject: "inject",
  probe: "probe",
} as const;

export const importJobData = z.object({ importJobId: z.string().uuid() });
export type ImportJobData = z.infer<typeof importJobData>;

export const mtaEventsJobData = z.object({
  receivedAt: z.string(),
  records: z.array(z.record(z.unknown())),
});
export type MtaEventsJobData = z.infer<typeof mtaEventsJobData>;

export const MAINTENANCE_JOBS = [
  "rollup",
  "rollup-today",
  "health-snapshot",
  "partitions",
  "retention",
  "blocklist",
  "watchdog",
] as const;
export type MaintenanceJob = (typeof MAINTENANCE_JOBS)[number];

const globalForQueues = globalThis as unknown as {
  importsQueue?: Queue<ImportJobData>;
  mtaEventsQueue?: Queue<MtaEventsJobData>;
};

export function importsQueue(): Queue<ImportJobData> {
  globalForQueues.importsQueue ??= new Queue<ImportJobData>(QUEUE.imports, {
    connection: bullConnection(),
  });
  return globalForQueues.importsQueue;
}

/** One BullMQ job per import (jobId = import id), so double-starting is a no-op. */
export async function enqueueImport(importJobId: string): Promise<void> {
  await importsQueue().add(
    "import",
    { importJobId },
    { jobId: importJobId, attempts: 1, removeOnComplete: 1_000, removeOnFail: 1_000 },
  );
}

export function mtaEventsQueue(): Queue<MtaEventsJobData> {
  globalForQueues.mtaEventsQueue ??= new Queue<MtaEventsJobData>(QUEUE.mtaEvents, {
    connection: bullConnection(),
  });
  return globalForQueues.mtaEventsQueue;
}

/** Raw Kumo log records, processed by the events worker (ADR-0004). Retried on failure. */
export async function enqueueMtaBatch(records: Record<string, unknown>[]): Promise<void> {
  await mtaEventsQueue().add(
    "batch",
    { receivedAt: new Date().toISOString(), records },
    {
      attempts: 10,
      backoff: { type: "exponential", delay: 2_000 },
      removeOnComplete: 5_000,
      removeOnFail: 10_000,
    },
  );
}

export const injectJobData = z.object({
  campaignId: z.string().uuid(),
  pairId: z.string().uuid(),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  messageIds: z.array(z.string().uuid()).min(1).max(1_000),
});
export type InjectJobData = z.infer<typeof injectJobData>;

const globalForInject = globalThis as unknown as { injectQueue?: Queue<InjectJobData> };

export function injectQueue(): Queue<InjectJobData> {
  globalForInject.injectQueue ??= new Queue<InjectJobData>(QUEUE.inject, {
    connection: bullConnection(),
  });
  return globalForInject.injectQueue;
}

/** Retry an MTA outage for ~10 minutes, then the worker hands the messages back to the dispatcher. */
export const INJECT_JOB_OPTIONS = {
  attempts: 6,
  backoff: { type: "exponential", delay: 10_000 },
  removeOnComplete: 2_000,
  removeOnFail: 5_000,
} as const;

export async function enqueueInjectJobs(jobs: InjectJobData[]): Promise<void> {
  await injectQueue().addBulk(
    jobs.map((data) => ({ name: "inject", data, opts: INJECT_JOB_OPTIONS })),
  );
}

const globalForTracking = globalThis as unknown as {
  trackingQueue?: Queue<TrackingHit>;
};

export function trackingQueue() {
  globalForTracking.trackingQueue ??= new Queue<TrackingHit>(QUEUE.tracking, {
    connection: bullConnection(),
  });
  return globalForTracking.trackingQueue;
}

/** Opens/clicks are recorded asynchronously; the public endpoints never wait on the DB. */
export async function enqueueTrackingHit(hit: TrackingHit) {
  await trackingQueue().add(hit.kind, hit, {
    attempts: 5,
    backoff: { type: "exponential", delay: 1_000 },
    removeOnComplete: 10_000,
    removeOnFail: 10_000,
  });
}
