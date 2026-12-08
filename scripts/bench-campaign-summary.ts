/**
 * Times getCampaignSummary on the largest campaign (cold + warm runs). Phase 3 target: < 1s.
 *   pnpm exec tsx scripts/bench-campaign-summary.ts
 */
import { performance } from "node:perf_hooks";
import { prisma } from "@/lib/db";
import { getCampaignSummary } from "@/server/stats/campaign-summary";

async function main(): Promise<void> {
  const biggest = await prisma.campaign.findFirst({
    orderBy: { totalRecipients: "desc" },
    select: { id: true, name: true, totalRecipients: true },
  });
  if (!biggest) throw new Error("No campaigns: run `pnpm db:seed -- --size large` first");

  const timings: number[] = [];
  let summary: Awaited<ReturnType<typeof getCampaignSummary>> | undefined;
  for (let run = 0; run < 6; run++) {
    const start = performance.now();
    summary = await getCampaignSummary(prisma, biggest.id);
    timings.push(performance.now() - start);
  }
  const [cold, ...warm] = timings;
  const warmAvg = warm.reduce((a, b) => a + b, 0) / warm.length;
  console.info(`${biggest.name} (${biggest.totalRecipients} recipients)`);
  console.info(
    `cold: ${cold?.toFixed(1)} ms · warm avg: ${warmAvg.toFixed(1)} ms · max: ${Math.max(...timings).toFixed(1)} ms`,
  );
  console.info(
    JSON.stringify({
      recipients: summary?.recipients,
      delivered: summary?.delivered,
      uniqueOpens: summary?.uniqueOpens,
      opens: summary?.opens,
      clicks: summary?.clicks,
    }),
  );
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
