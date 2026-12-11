import type Redis from "ioredis";
import nodemailer from "nodemailer";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { redis } from "@/lib/redis";

/**
 * Operational alerts by email (D6) through an external SMTP account, never through the sending
 * pairs. The same alert key is sent at most once per dedupe window, so a flapping condition
 * does not flood the inbox. Sending an alert never throws: a broken SMTP setup is logged.
 */

export type Severity = "critical" | "warning" | "info";

export interface Alert {
  /** Dedupe key, e.g. "pair-unreachable:<pairId>". */
  key: string;
  severity: Severity;
  subject: string;
  /** Plain text: what happened and what to do. No secrets, no recipient data. */
  body: string;
}

export type Alerter = (alert: Alert) => Promise<void>;

/** Sender: a bare address, or name + address (nodemailer quotes and encodes the name). */
export type AlertSender = string | { name: string; address: string };

/** The alert sender from env: ALERT_EMAIL_FROM (else the first recipient) + optional display name. */
export function alertSender(e: {
  ALERT_EMAIL_FROM?: string;
  ALERT_EMAIL_FROM_NAME?: string;
  ALERT_EMAIL_TO: string[];
}): AlertSender {
  const address = e.ALERT_EMAIL_FROM ?? e.ALERT_EMAIL_TO[0] ?? "ems@localhost";
  return e.ALERT_EMAIL_FROM_NAME ? { name: e.ALERT_EMAIL_FROM_NAME, address } : address;
}

export interface EmailAlerterOptions {
  redis: Pick<Redis, "set">;
  send: (mail: {
    from: AlertSender;
    to: string[];
    subject: string;
    text: string;
  }) => Promise<unknown>;
  from: AlertSender;
  to: string[];
  dedupeSeconds?: number;
}

export const alertDedupeKey = (key: string) => `ems:alert:${key}`;

export function createEmailAlerter(opts: EmailAlerterOptions): Alerter {
  const dedupe = opts.dedupeSeconds ?? 30 * 60;
  return async (alert) => {
    try {
      const fresh = await opts.redis
        .set(alertDedupeKey(alert.key), "1", "EX", dedupe, "NX")
        .catch(() => "OK"); // Redis down: better a duplicate than a missed alert
      if (fresh !== "OK") return;
      await opts.send({
        from: opts.from,
        to: opts.to,
        subject: `[EMS ${alert.severity}] ${alert.subject}`,
        text: `${alert.body}\n\n— EMS (${new Date().toISOString()})`,
      });
      logger.info("alert sent", { key: alert.key, severity: alert.severity });
    } catch (err) {
      logger.error("alert could not be sent", { key: alert.key, subject: alert.subject, err });
    }
  };
}

const logOnly: Alerter = async (alert) => {
  logger.warn("ALERT (email alerts not configured)", {
    key: alert.key,
    severity: alert.severity,
    subject: alert.subject,
  });
};

const globalForAlerts = globalThis as unknown as { alerter?: Alerter };

/** The process-wide alerter from env (ALERT_SMTP_URL, ALERT_EMAIL_TO); logs only when unset. */
export function alerter(): Alerter {
  if (!globalForAlerts.alerter) {
    const e = env();
    if (!e.ALERT_SMTP_URL || e.ALERT_EMAIL_TO.length === 0) {
      globalForAlerts.alerter = logOnly;
    } else {
      const transport = nodemailer.createTransport(e.ALERT_SMTP_URL);
      globalForAlerts.alerter = createEmailAlerter({
        redis: redis(),
        send: (mail) => transport.sendMail(mail),
        from: alertSender(e),
        to: e.ALERT_EMAIL_TO,
      });
    }
  }
  return globalForAlerts.alerter;
}

/** Fire-and-forget convenience for call sites without an injected alerter. */
export async function notify(alert: Alert): Promise<void> {
  await alerter()(alert);
}
