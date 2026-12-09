import type { PrismaClient } from "@prisma/client";
import type Redis from "ioredis";
import { notFound } from "@/server/api/errors";
import type { SessionUser } from "@/server/auth/session";
import { usage } from "@/server/dispatch/capacity";
import { pairDailyCap } from "@/server/dispatch/caps";
import { readKillSwitch } from "@/server/dispatch/stop-flags";
import { hasUnsubscribeTag } from "@/server/mail/compile";
import { getSetting } from "@/server/settings/service";
import { prepareTemplate } from "@/server/templates/service";
import { formatUtcDay } from "@/server/time";
import { estimateRecipients } from "./service";

export type CheckStatus = "ok" | "warn" | "fail";

export interface CheckItem {
  key: "recipients" | "suppression" | "auth" | "unsubscribe" | "content" | "capacity" | "sending";
  label: string;
  status: CheckStatus;
  detail: string;
}

export interface CampaignChecklist {
  items: CheckItem[];
  /** No "fail" item: scheduling is allowed (warnings are for the sender to judge). */
  ready: boolean;
  recipients: number;
  needsApproval: boolean;
  approvalThreshold: number;
  capacity: { headroomToday: number; dailyCap: number; estimatedDays: number | null };
}

const fmt = (n: number) => n.toLocaleString("en-GB");

/**
 * Pre-send review (EMS-PLAN §12): who receives it, whether the sending domains are
 * authenticated, that unsubscribe is present, that suppressions are applied, and whether
 * today's warmup caps have room. Read-only; the dispatcher re-checks everything at send time.
 */
export async function campaignChecklist(
  deps: { db: PrismaClient; redis: Redis; globalDailyCap: number },
  user: SessionUser,
  campaignId: string,
  now = new Date(),
): Promise<CampaignChecklist> {
  const { db, redis } = deps;
  const campaign = await db.campaign.findUnique({
    where: { id: campaignId },
    include: { template: true },
  });
  if (!campaign) throw notFound("Campaign");

  const [recipients, listTotal, approval, killSwitch, pairs] = await Promise.all([
    estimateRecipients(db, campaign.listId),
    db.listMembership.count({ where: { listId: campaign.listId } }),
    getSetting(db, "campaign.approval"),
    readKillSwitch(db),
    db.sendingPair.findMany({
      where: { status: "ACTIVE", OR: [{ brandId: campaign.brandId }, { brandId: null }] },
      orderBy: { number: "asc" },
      include: {
        domain: { select: { name: true, status: true } },
        warmupPlan: { include: { stages: { orderBy: { dayFrom: "asc" } } } },
      },
    }),
  ]);
  const items: CheckItem[] = [];

  items.push(
    recipients > 0
      ? {
          key: "recipients",
          label: "Recipients",
          status: "ok",
          detail: `${fmt(recipients)} people will receive this campaign.`,
        }
      : {
          key: "recipients",
          label: "Recipients",
          status: "fail",
          detail: "The list has no sendable contacts.",
        },
  );

  const excluded = Math.max(0, listTotal - recipients);
  items.push({
    key: "suppression",
    label: "Suppressions applied",
    status: "ok",
    detail: excluded
      ? `${fmt(excluded)} of ${fmt(listTotal)} contacts on the list are skipped (unsubscribed, bounced, complained or invalid). Checked again right before each message is sent.`
      : "No contact on the list is suppressed. Checked again right before each message is sent.",
  });

  const authed = pairs.filter((p) => p.domain.status === "ACTIVE");
  const unauthed = pairs.filter((p) => p.domain.status !== "ACTIVE");
  items.push(
    authed.length === 0
      ? {
          key: "auth",
          label: "Sending domains authenticated",
          status: "fail",
          detail:
            pairs.length === 0
              ? "No active sending pair can send for this brand."
              : `No active pair has a verified domain (SPF, DKIM, DMARC): ${unauthed.map((p) => p.domain.name).join(", ")}.`,
        }
      : {
          key: "auth",
          label: "Sending domains authenticated",
          status: unauthed.length ? "warn" : "ok",
          detail:
            `${authed.length} pair${authed.length === 1 ? "" : "s"} with verified SPF, DKIM and DMARC: ${authed.map((p) => p.domain.name).join(", ")}.` +
            (unauthed.length
              ? ` Not verified (not used): ${unauthed.map((p) => p.domain.name).join(", ")}.`
              : ""),
        },
  );

  items.push({
    key: "unsubscribe",
    label: "Unsubscribe link",
    status: "ok",
    detail: hasUnsubscribeTag(campaign.template.html)
      ? "The template contains {{unsubscribe_url}}; one-click unsubscribe headers are added to every message."
      : "The template has no {{unsubscribe_url}}: a footer with an unsubscribe link and the postal address is added. One-click unsubscribe headers are added to every message.",
  });

  const warnings = prepareTemplate(campaign.template.html, campaign.template.text).warnings.filter(
    (w) => !w.startsWith("No {{unsubscribe_url}}"),
  );
  items.push({
    key: "content",
    label: "Content",
    status: warnings.length ? "warn" : "ok",
    detail: warnings.length ? warnings.join(" ") : "No problems found in the template.",
  });

  const day = formatUtcDay(now);
  const used = await usage(
    redis,
    day,
    authed.map((p) => p.id),
  );
  const caps = authed.map((p) =>
    pairDailyCap(
      {
        status: p.status,
        warmupStartedOn: p.warmupStartedOn,
        warmupDay: p.warmupDay,
        capOverride: p.capOverride,
        stages: p.warmupPlan?.stages ?? [],
      },
      now,
    ),
  );
  const dailyCap = Math.min(
    deps.globalDailyCap,
    caps.reduce((a, b) => a + b, 0),
  );
  const pairHeadroom = authed.reduce(
    (sum, p, i) => sum + Math.max(0, (caps[i] ?? 0) - (used.pairs.get(p.id) ?? 0)),
    0,
  );
  const headroomToday = Math.max(0, Math.min(pairHeadroom, deps.globalDailyCap - used.global));
  const estimatedDays =
    recipients === 0
      ? 0
      : dailyCap > 0
        ? Math.max(
            1,
            Math.ceil((recipients - headroomToday) / dailyCap) + (headroomToday > 0 ? 1 : 0),
          )
        : null;
  items.push(
    dailyCap === 0
      ? {
          key: "capacity",
          label: "Warmup cap headroom",
          status: "fail",
          detail: "The eligible pairs have no daily capacity (warmup not started or capped at 0).",
        }
      : {
          key: "capacity",
          label: "Warmup cap headroom",
          status: recipients > headroomToday ? "warn" : "ok",
          detail:
            recipients > headroomToday
              ? `Only ${fmt(headroomToday)} of ${fmt(recipients)} can be sent today (daily cap ${fmt(dailyCap)}); the rest continues on the following days, about ${estimatedDays} day${estimatedDays === 1 ? "" : "s"} in total.`
              : `${fmt(headroomToday)} messages of room left today across the eligible pairs.`,
        },
  );

  const needsApproval =
    user.role !== "ADMIN" && approval.enabled && recipients > approval.threshold;
  const pastSchedule =
    campaign.scheduledAt !== null && campaign.scheduledAt.getTime() < now.getTime() - 60_000;
  items.push(
    killSwitch.active
      ? {
          key: "sending",
          label: "Sending status",
          status: "warn",
          detail: `All sending is halted by the kill switch${killSwitch.reason ? ` (${killSwitch.reason})` : ""}. The campaign can be scheduled but nothing is sent until an admin lifts it.`,
        }
      : pastSchedule
        ? {
            key: "sending",
            label: "Sending status",
            status: "fail",
            detail: "The scheduled time is in the past. Change it or clear it to send now.",
          }
        : {
            key: "sending",
            label: "Sending status",
            status: needsApproval ? "warn" : "ok",
            detail: needsApproval
              ? `Over ${fmt(approval.threshold)} recipients: an admin must approve it before it is sent.`
              : campaign.scheduledAt
                ? `Will start at the scheduled time.`
                : "Will start within a minute of scheduling.",
          },
  );

  return {
    items,
    ready: !items.some((i) => i.status === "fail"),
    recipients,
    needsApproval,
    approvalThreshold: approval.threshold,
    capacity: { headroomToday, dailyCap, estimatedDays },
  };
}
