/**
 * Send an operational alert from a shell script (deploy, backup), through the same email
 * alerter the worker uses (ALERT_SMTP_URL / ALERT_EMAIL_TO). The body is read from stdin.
 *
 *   echo "Deploy of abc123 failed; rolled back to def456" | \
 *     pnpm alert:send --key deploy-failed --severity critical --subject "Deploy failed"
 *   pnpm alert:send --test        sends a test alert (go-live check)
 */
import { parseArgs } from "node:util";
import { z } from "zod";
import { cliArgs } from "@/lib/cli-args";
import { redis } from "@/lib/redis";
import { env } from "@/lib/env";
import { alerter } from "@/server/alerts/alerts";

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8").trim();
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: cliArgs(),
    options: {
      key: { type: "string" },
      severity: { type: "string", default: "warning" },
      subject: { type: "string" },
      test: { type: "boolean", default: false },
    },
  });
  if (!env().ALERT_SMTP_URL || env().ALERT_EMAIL_TO.length === 0) {
    throw new Error("Email alerts are not configured (ALERT_SMTP_URL, ALERT_EMAIL_TO)");
  }
  const alert = values.test
    ? {
        key: `test:${Date.now()}`,
        severity: "info" as const,
        subject: "Test alert",
        body: "If you can read this, EMS alerts reach you.",
      }
    : {
        key: z.string().min(1).max(200).parse(values.key),
        severity: z.enum(["critical", "warning", "info"]).parse(values.severity),
        subject: z.string().min(1).max(200).parse(values.subject),
        body: (await readStdin()) || "(no details)",
      };
  await alerter()(alert);
  console.info(`alert "${alert.subject}" handed to ${env().ALERT_EMAIL_TO.join(", ")}`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => redis().disconnect());
