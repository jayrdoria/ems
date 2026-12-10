import type { MessageStatus, Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { formatUtcDay, utcDayStart } from "@/server/time";

export interface CampaignSummary {
  campaignId: string;
  recipients: number;
  byStatus: Record<MessageStatus, number>;
  injected: number;
  delivered: number;
  deferred: number;
  bounceHard: number;
  bounceSoft: number;
  complaints: number;
  unsubscribes: number;
  /** All opens, including machine opens (Apple MPP, image proxies). Directional only (D-10). */
  opens: number;
  machineOpens: number;
  /** Distinct recipients with at least one human open, over the campaign's lifetime. */
  uniqueOpens: number;
  clicks: number;
  botClicks: number;
  /** Distinct recipients with at least one non-bot click, over the campaign's lifetime. */
  uniqueClicks: number;
  rates: {
    /** Each rate is relative to delivered messages (0 when nothing delivered). */
    uniqueOpen: number;
    uniqueClick: number;
    complaint: number;
    unsubscribe: number;
    /** Hard bounces relative to injected messages. */
    hardBounce: number;
  };
}

const EMPTY_STATUS: Record<MessageStatus, number> = {
  QUEUED: 0,
  DISPATCHED: 0,
  INJECTED: 0,
  DELIVERED: 0,
  DEFERRED: 0,
  BOUNCED_SOFT: 0,
  BOUNCED_HARD: 0,
  FAILED: 0,
  SKIPPED: 0,
};

type Counters = Pick<
  CampaignSummary,
  | "injected"
  | "delivered"
  | "deferred"
  | "bounceHard"
  | "bounceSoft"
  | "complaints"
  | "unsubscribes"
  | "opens"
  | "machineOpens"
  | "clicks"
  | "botClicks"
>;

interface CounterRow {
  injected: bigint | null;
  delivered: bigint | null;
  deferred: bigint | null;
  bounce_hard: bigint | null;
  bounce_soft: bigint | null;
  complaints: bigint | null;
  unsubscribes: bigint | null;
  opens: bigint | null;
  machine_opens: bigint | null;
  clicks: bigint | null;
  bot_clicks: bigint | null;
}

const toCounters = (row: CounterRow | undefined): Counters => ({
  injected: Number(row?.injected ?? 0),
  delivered: Number(row?.delivered ?? 0),
  deferred: Number(row?.deferred ?? 0),
  bounceHard: Number(row?.bounce_hard ?? 0),
  bounceSoft: Number(row?.bounce_soft ?? 0),
  complaints: Number(row?.complaints ?? 0),
  unsubscribes: Number(row?.unsubscribes ?? 0),
  opens: Number(row?.opens ?? 0),
  machineOpens: Number(row?.machine_opens ?? 0),
  clicks: Number(row?.clicks ?? 0),
  botClicks: Number(row?.bot_clicks ?? 0),
});

function addCounters(x: Counters, y: Counters): Counters {
  const out = { ...x };
  for (const key of Object.keys(out) as (keyof Counters)[]) out[key] = x[key] + y[key];
  return out;
}

const ratio = (part: number, whole: number) => (whole > 0 ? part / whole : 0);

/** The only campaign numbers that need message rows; frozen before retention deletes them. */
export interface MessageStats {
  byStatus: Record<MessageStatus, number>;
  recipients: number;
  uniqueOpens: number;
  uniqueClicks: number;
}

const messageStatsSchema = z.object({
  byStatus: z.record(z.number()),
  recipients: z.number(),
  uniqueOpens: z.number(),
  uniqueClicks: z.number(),
});

/** Status counts and unique opens/clicks from the campaign's message rows. */
export async function computeMessageStats(
  db: Pick<PrismaClient, "$queryRaw"> | Prisma.TransactionClient,
  campaignId: string,
): Promise<MessageStats> {
  const rows = await db.$queryRaw<
    { status: MessageStatus; n: bigint; opened: bigint; clicked: bigint }[]
  >`
    SELECT status, count(*) AS n, count(first_opened_at) AS opened, count(first_clicked_at) AS clicked
    FROM message WHERE campaign_id = ${campaignId}::uuid
    GROUP BY status`;
  const stats: MessageStats = {
    byStatus: { ...EMPTY_STATUS },
    recipients: 0,
    uniqueOpens: 0,
    uniqueClicks: 0,
  };
  for (const row of rows) {
    stats.byStatus[row.status] = Number(row.n);
    stats.recipients += Number(row.n);
    stats.uniqueOpens += Number(row.opened);
    stats.uniqueClicks += Number(row.clicked);
  }
  return stats;
}

/** Frozen stats when retention already removed (some of) the campaign's message rows. */
async function frozenMessageStats(
  db: PrismaClient,
  campaignId: string,
): Promise<MessageStats | null> {
  const campaign = await db.campaign.findUnique({
    where: { id: campaignId },
    select: { messageStats: true },
  });
  const parsed = messageStatsSchema.safeParse(campaign?.messageStats);
  if (!parsed.success) return null;
  return { ...parsed.data, byStatus: { ...EMPTY_STATUS, ...parsed.data.byStatus } };
}

/**
 * Campaign totals = rollups for every day before today + raw events for today only
 * (daily_stat for today is not final). Unique opens/clicks come from message columns
 * because per-day uniques cannot be summed.
 */
export async function getCampaignSummary(
  db: PrismaClient,
  campaignId: string,
  now: Date = new Date(),
): Promise<CampaignSummary> {
  const todayStart = utcDayStart(now);
  const today = formatUtcDay(todayStart);

  const [messageStats, rolled, live] = await Promise.all([
    frozenMessageStats(db, campaignId).then(
      (frozen) => frozen ?? computeMessageStats(db, campaignId),
    ),
    db.$queryRaw<CounterRow[]>`
      SELECT sum(injected) AS injected, sum(delivered) AS delivered, sum(deferred) AS deferred,
             sum(bounce_hard) AS bounce_hard, sum(bounce_soft) AS bounce_soft,
             sum(complaints) AS complaints, sum(unsubscribes) AS unsubscribes,
             sum(opens) AS opens, sum(machine_opens) AS machine_opens,
             sum(clicks) AS clicks, sum(bot_clicks) AS bot_clicks
      FROM daily_stat
      WHERE scope = 'CAMPAIGN' AND scope_id = ${campaignId} AND day < ${today}::date`,
    db.$queryRaw<CounterRow[]>`
      SELECT count(*) FILTER (WHERE type = 'INJECTED') AS injected,
             count(*) FILTER (WHERE type = 'DELIVERED') AS delivered,
             count(*) FILTER (WHERE type = 'DEFERRED') AS deferred,
             count(*) FILTER (WHERE type = 'BOUNCE_HARD') AS bounce_hard,
             count(*) FILTER (WHERE type = 'BOUNCE_SOFT') AS bounce_soft,
             count(*) FILTER (WHERE type = 'COMPLAINT') AS complaints,
             count(*) FILTER (WHERE type = 'UNSUBSCRIBE') AS unsubscribes,
             count(*) FILTER (WHERE type = 'OPEN') AS opens,
             count(*) FILTER (WHERE type = 'OPEN' AND is_machine) AS machine_opens,
             count(*) FILTER (WHERE type = 'CLICK') AS clicks,
             count(*) FILTER (WHERE type = 'CLICK' AND is_machine) AS bot_clicks
      FROM event
      WHERE campaign_id = ${campaignId}::uuid AND occurred_at >= ${todayStart}`,
  ]);

  const { byStatus, recipients, uniqueOpens, uniqueClicks } = messageStats;

  const totals = addCounters(toCounters(rolled[0]), toCounters(live[0]));

  return {
    campaignId,
    recipients,
    byStatus,
    ...totals,
    uniqueOpens,
    uniqueClicks,
    rates: {
      uniqueOpen: ratio(uniqueOpens, totals.delivered),
      uniqueClick: ratio(uniqueClicks, totals.delivered),
      complaint: ratio(totals.complaints, totals.delivered),
      unsubscribe: ratio(totals.unsubscribes, totals.delivered),
      hardBounce: ratio(totals.bounceHard, totals.injected),
    },
  };
}
