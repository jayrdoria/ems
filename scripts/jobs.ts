/**
 * Maintenance jobs, runnable by hand now and scheduled by the worker service later.
 *
 *   pnpm job rollup                         yesterday + today (UTC)
 *   pnpm job rollup --from 2026-11-01 --to 2026-11-30
 *   pnpm job partitions                     keep event partitions 2 months ahead
 *   pnpm job retention                      drop old event partitions + delete old messages
 */
import { cliArgs } from "@/lib/cli-args";
import { parseArgs } from "node:util";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { ensureEventPartitions } from "@/server/jobs/event-partitions";
import { dropExpiredEventPartitions, deleteExpiredMessages } from "@/server/jobs/retention";
import { rollupDays } from "@/server/jobs/rollup";
import { addUtcDays, parseUtcDay, utcDayStart, utcDaysBetween } from "@/server/time";

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    args: cliArgs(),
    allowPositionals: true,
    options: { from: { type: "string" }, to: { type: "string" } },
  });
  const job = positionals[0];
  const today = utcDayStart(new Date());

  switch (job) {
    case "rollup": {
      const from = values.from ? parseUtcDay(values.from) : addUtcDays(today, -1);
      const to = values.to ? parseUtcDay(values.to) : today;
      const days = utcDaysBetween(from, to);
      const rows = await rollupDays(prisma, days);
      console.info(`rollup: ${days.length} day(s), ${rows} row(s)`);
      return;
    }
    case "partitions": {
      const created = await ensureEventPartitions(prisma, { monthsAhead: 2 });
      console.info(`partitions: ${created} created`);
      return;
    }
    case "retention": {
      const config = env();
      await ensureEventPartitions(prisma, { monthsAhead: 2 });
      const partitions = await dropExpiredEventPartitions(prisma, {
        retentionDays: config.EVENT_RETENTION_DAYS,
      });
      const messages = await deleteExpiredMessages(prisma, {
        retentionMonths: config.MESSAGE_RETENTION_MONTHS,
      });
      console.info(
        `retention: dropped [${partitions.dropped.join(", ")}], rolled up ${partitions.rolledUp.length} day(s) first, deleted ${messages} message(s)`,
      );
      return;
    }
    default:
      throw new Error(`Unknown job "${job ?? ""}". Use: rollup | partitions | retention`);
  }
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
