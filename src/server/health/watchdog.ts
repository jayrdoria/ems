import type Redis from "ioredis";
import type { Alert } from "@/server/alerts/alerts";

/**
 * Watchdog (every 5 minutes): conditions nobody would notice on the dashboard in time.
 *  - mail was handed to KumoMTA but no delivery report has come back for 15 minutes since
 *    (KumoMTA log hook or the webhook broken: bounces and complaints would go uncounted)
 *  - the inject queue keeps growing (KumoMTA slow or down)
 * The worker marks the first inject that has no report after it, and clears it on every report batch.
 */
export const FIRST_UNREPORTED_KEY = "ems:watch:first-unreported-inject";

export const WATCHDOG = {
  silenceMs: 15 * 60_000,
  maxInjectBacklog: 5_000,
} as const;

/** After a successful inject: remember when unreported sending began (kept if already set). */
export async function markInjected(redis: Redis, now = Date.now()): Promise<void> {
  await redis.set(FIRST_UNREPORTED_KEY, String(now), "EX", 7 * 86_400, "NX");
}

/** After an MTA report batch: reports are flowing. */
export async function markReportReceived(redis: Redis): Promise<void> {
  await redis.del(FIRST_UNREPORTED_KEY);
}

export async function readFirstUnreported(redis: Redis): Promise<number | null> {
  const v = await redis.get(FIRST_UNREPORTED_KEY);
  return v ? Number(v) : null;
}

/** Pure: which alerts the current state calls for. */
export function watchdogAlerts(s: {
  now: number;
  firstUnreported: number | null;
  injectBacklog: number;
}): Alert[] {
  const alerts: Alert[] = [];
  if (s.firstUnreported !== null && s.now - s.firstUnreported > WATCHDOG.silenceMs) {
    const minutes = Math.round((s.now - s.firstUnreported) / 60_000);
    alerts.push({
      key: "mta-reports-silent",
      severity: "critical",
      subject: `No delivery reports from KumoMTA for ${minutes} minutes while sending`,
      body: "Mail is being handed to KumoMTA but no delivery/bounce reports reach EMS, so bounces and complaints are not being counted.\nCheck the kumomta container logs (log hook → MTA_WEBHOOK_URL) and the app.\nConsider the kill switch until it is fixed.",
    });
  }
  if (s.injectBacklog > WATCHDOG.maxInjectBacklog) {
    alerts.push({
      key: "inject-backlog",
      severity: "warning",
      subject: `${s.injectBacklog} inject jobs waiting`,
      body: "The inject queue is growing: KumoMTA may be slow or down. Check `docker compose ps` and the kumomta logs.",
    });
  }
  return alerts;
}
