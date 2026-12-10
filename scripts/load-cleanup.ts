/**
 * Removes everything `pnpm load-test` created (dev stack only), so the dashboard numbers and
 * today's send caps reflect real use again:
 *   docker compose exec app pnpm load-test:cleanup
 * Deletes "Load …" campaigns with their messages and events, the load lists, `load-…@load.example.com`
 * contacts, load templates and leftover load warmup plans, then lets today's cap counters and
 * rollups rebuild from the remaining data.
 */
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { redis } from "@/lib/redis";
import { rollupDay } from "@/server/jobs/rollup";
import { formatUtcDay, utcDayStart } from "@/server/time";

async function main(): Promise<void> {
  if (env().NODE_ENV === "production")
    throw new Error("load-test cleanup is for the dev stack only");

  const campaigns = await prisma.campaign.findMany({
    where: { name: { startsWith: "Load " } },
    select: { id: true },
  });
  const ids = campaigns.map((c) => c.id);
  if (ids.length) {
    const events =
      await prisma.$executeRaw`DELETE FROM event WHERE campaign_id = ANY(${ids}::uuid[])`;
    const messages = await prisma.message.deleteMany({ where: { campaignId: { in: ids } } });
    await prisma.dailyStat.deleteMany({ where: { scope: "CAMPAIGN", scopeId: { in: ids } } });
    await prisma.campaign.deleteMany({ where: { id: { in: ids } } });
    console.info(`campaigns ${ids.length}, messages ${messages.count}, events ${events}`);
  }
  const lists = await prisma.contactList.deleteMany({ where: { name: { startsWith: "Load " } } });
  const contacts =
    await prisma.$executeRaw`DELETE FROM contact WHERE email LIKE 'load-%@load.example.com'`;
  const templates = await prisma.template.deleteMany({ where: { name: { startsWith: "Load " } } });
  const plans = await prisma.warmupPlan.deleteMany({
    where: { name: { startsWith: "Load test " }, pairs: { none: {} } },
  });
  console.info(
    `lists ${lists.count}, contacts ${contacts}, templates ${templates.count}, plans ${plans.count}`,
  );

  // Today's cap counters are rebuilt from the remaining messages on the next dispatcher tick.
  const day = formatUtcDay(new Date());
  const keys = await redis().keys(`ems:cap:${day}:*`);
  if (keys.length) await redis().del(...keys);
  await rollupDay(prisma, utcDayStart(new Date()));
  console.info(`cap counters reset for ${day}, today's rollup recomputed`);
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
