import type { Campaign, Prisma, PrismaClient } from "@prisma/client";
import type Redis from "ioredis";
import { z } from "zod";
import { logger } from "@/lib/logger";
import { badRequest, forbidden, notFound } from "@/server/api/errors";
import { audit } from "@/server/audit";
import type { SessionUser } from "@/server/auth/session";
import {
  campaignStopKey,
  KILL_SWITCH_KEY,
  KILL_SWITCH_SETTING,
  readKillSwitch,
} from "@/server/dispatch/stop-flags";
import { cancelMtaSuspension, suspendInMta, type MtaConfig } from "@/server/mta/client";
import { getSetting } from "@/server/settings/service";
import { sendTestMessages, testSendSchema } from "@/server/mail/test-send";
import { assertTransition, resumeTarget } from "./state";
import { notify } from "@/server/alerts/alerts";

export { testSendSchema };

interface Actor {
  user: SessionUser;
  ip: string;
}

export interface CampaignDeps {
  db: PrismaClient;
  redis: Redis;
  mta: MtaConfig;
}

const singleLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !/[\r\n]/.test(v), "Must be a single line");

const minuteOfDay = z.number().int().min(0).max(1440);

const campaignFields = {
  name: z.string().trim().min(1).max(160),
  brandId: z.string().uuid(),
  templateId: z.string().uuid(),
  listId: z.string().uuid(),
  subject: singleLine(200),
  preheader: z.string().trim().max(200).nullable().optional(),
  scheduledAt: z.coerce.date().nullable().optional(),
  sendWindowStart: minuteOfDay.nullable().optional(),
  sendWindowEnd: minuteOfDay.nullable().optional(),
  throttlePerHour: z.number().int().min(1).max(1_000_000).nullable().optional(),
  trackOpens: z.boolean().default(true),
  trackClicks: z.boolean().default(true),
};

const windowConsistent = (v: { sendWindowStart?: number | null; sendWindowEnd?: number | null }) =>
  (v.sendWindowStart == null) === (v.sendWindowEnd == null) &&
  (v.sendWindowStart == null || v.sendWindowStart !== v.sendWindowEnd);

export const createCampaignSchema = z
  .object(campaignFields)
  .strict()
  .refine(windowConsistent, {
    message: "Set both window ends (different values) or neither",
    path: ["sendWindowEnd"],
  });

export const updateCampaignSchema = z
  .object(campaignFields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

export const campaignIdParams = z.object({ id: z.string().uuid() });
export const campaignActionParams = z.object({
  id: z.string().uuid(),
  action: z.enum(["schedule", "approve", "reject", "pause", "resume", "cancel"]),
});

async function assertReferences(
  db: PrismaClient,
  input: { brandId?: string; templateId?: string; listId?: string },
  current?: Campaign,
) {
  const brandId = input.brandId ?? current?.brandId;
  const templateId = input.templateId ?? current?.templateId;
  const listId = input.listId ?? current?.listId;
  const [template, list] = await Promise.all([
    templateId
      ? db.template.findUnique({ where: { id: templateId }, select: { brandId: true } })
      : null,
    listId ? db.contactList.findUnique({ where: { id: listId }, select: { id: true } }) : null,
  ]);
  if (!template) throw notFound("Template");
  if (!list) throw notFound("List");
  if (template.brandId !== brandId) throw badRequest("The template belongs to a different brand");
}

export async function listCampaigns(db: PrismaClient) {
  return db.campaign.findMany({
    orderBy: { createdAt: "desc" },
    take: 200,
    include: { brand: { select: { slug: true, name: true } }, list: { select: { name: true } } },
  });
}

export async function getCampaign(db: PrismaClient, id: string) {
  const campaign = await db.campaign.findUnique({
    where: { id },
    include: {
      brand: { select: { id: true, slug: true, name: true } },
      template: { select: { id: true, name: true } },
      list: { select: { id: true, name: true } },
      links: { orderBy: { position: "asc" } },
    },
  });
  if (!campaign) throw notFound("Campaign");
  return campaign;
}

export async function createCampaign(
  db: PrismaClient,
  actor: Actor,
  input: z.infer<typeof createCampaignSchema>,
) {
  await assertReferences(db, input);
  const campaign = await db.campaign.create({ data: { ...input, createdById: actor.user.id } });
  await audit(db, {
    actorId: actor.user.id,
    action: "campaign.create",
    entityType: "campaign",
    entityId: campaign.id,
    metadata: { name: campaign.name },
    ip: actor.ip,
  });
  return campaign;
}

export async function updateCampaign(
  db: PrismaClient,
  actor: Actor,
  id: string,
  input: z.infer<typeof updateCampaignSchema>,
) {
  const current = await db.campaign.findUnique({ where: { id } });
  if (!current) throw notFound("Campaign");
  assertTransition(current.status, "edit");
  await assertReferences(db, input, current);
  if (!windowConsistent({ ...current, ...input }))
    throw badRequest("Set both send window ends (different values) or neither");
  const campaign = await db.campaign.update({ where: { id }, data: input });
  await audit(db, {
    actorId: actor.user.id,
    action: "campaign.update",
    entityType: "campaign",
    entityId: id,
    metadata: { fields: Object.keys(input) },
    ip: actor.ip,
  });
  return campaign;
}

export async function deleteCampaign(db: PrismaClient, actor: Actor, id: string): Promise<void> {
  const current = await db.campaign.findUnique({ where: { id } });
  if (!current) throw notFound("Campaign");
  assertTransition(current.status, "delete");
  await db.campaign.delete({ where: { id } });
  await audit(db, {
    actorId: actor.user.id,
    action: "campaign.delete",
    entityType: "campaign",
    entityId: id,
    ip: actor.ip,
  });
}

/** Recipients a schedule would reach right now (active list members minus suppressions). */
export async function estimateRecipients(db: PrismaClient, listId: string): Promise<number> {
  const [row] = await db.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n FROM list_membership lm JOIN contact c ON c.id = lm.contact_id
    WHERE lm.list_id = ${listId}::uuid AND c.status = 'ACTIVE'
      AND NOT EXISTS (SELECT 1 FROM suppression s WHERE s.email = c.email)`;
  return Number(row?.n ?? 0);
}

async function mtaSuspend(deps: CampaignDeps, campaignId: string, reason: string) {
  try {
    const id = await suspendInMta(deps.mta, { campaign: campaignId }, reason);
    await deps.redis.set(`ems:mta-suspend:campaign:${campaignId}`, id, "EX", 86_400);
  } catch (err) {
    // The EMS-side stop (no more injection) already holds; log the MTA-side failure loudly.
    logger.error("could not suspend campaign in MTA", { campaignId, err });
  }
}

async function mtaResume(deps: CampaignDeps, campaignId: string) {
  const key = `ems:mta-suspend:campaign:${campaignId}`;
  const id = await deps.redis.get(key);
  if (!id) return;
  try {
    await cancelMtaSuspension(deps.mta, id);
    await deps.redis.del(key);
  } catch (err) {
    logger.error("could not lift MTA suspension", { campaignId, err });
  }
}

export async function campaignAction(
  deps: CampaignDeps,
  actor: Actor,
  id: string,
  action: z.infer<typeof campaignActionParams>["action"],
  now = new Date(),
) {
  const { db, redis } = deps;
  const current = await db.campaign.findUnique({ where: { id } });
  if (!current) throw notFound("Campaign");
  assertTransition(current.status, action);
  if ((action === "approve" || action === "reject") && actor.user.role !== "ADMIN") {
    throw forbidden("Only admins can approve campaigns");
  }

  let data: Prisma.CampaignUpdateInput;
  let metadata: Prisma.InputJsonObject = {};
  switch (action) {
    case "schedule": {
      if (current.scheduledAt && current.scheduledAt.getTime() < now.getTime() - 60_000) {
        throw badRequest("The scheduled time is in the past");
      }
      const recipients = await estimateRecipients(db, current.listId);
      if (recipients === 0) throw badRequest("The list has no sendable recipients");
      const approval = await getSetting(db, "campaign.approval");
      const needsApproval =
        actor.user.role !== "ADMIN" && approval.enabled && recipients > approval.threshold;
      data = needsApproval ? { status: "PENDING_APPROVAL" } : { status: "SCHEDULED" };
      metadata = { recipients, needsApproval, threshold: approval.threshold };
      break;
    }
    case "approve":
      data = {
        status: "SCHEDULED",
        approvedBy: { connect: { id: actor.user.id } },
        approvedAt: now,
      };
      break;
    case "reject":
      data = { status: "DRAFT" };
      break;
    case "pause":
      data = { status: "PAUSED" };
      await redis.set(campaignStopKey(id), "PAUSED");
      await mtaSuspend(deps, id, `paused by ${actor.user.email}`);
      break;
    case "resume":
      data = { status: resumeTarget(current.startedAt) };
      await redis.del(campaignStopKey(id));
      await mtaResume(deps, id);
      break;
    case "cancel":
      data = { status: "CANCELLED", completedAt: now };
      await redis.set(campaignStopKey(id), "CANCELLED", "EX", 7 * 86_400);
      await db.message.updateMany({
        where: { campaignId: id, status: "QUEUED" },
        data: { status: "SKIPPED", skipReason: "cancelled" },
      });
      await mtaSuspend(deps, id, `cancelled by ${actor.user.email}`);
      break;
  }

  const updated = await db.campaign.update({ where: { id }, data });
  await audit(db, {
    actorId: actor.user.id,
    action: `campaign.${action}`,
    entityType: "campaign",
    entityId: id,
    metadata,
    ip: actor.ip,
  });
  return updated;
}

// ───────────── Kill switch ─────────────

export const killSwitchSchema = z
  .object({ active: z.boolean(), reason: z.string().trim().max(500).optional() })
  .strict();

export async function getKillSwitch(db: PrismaClient) {
  return readKillSwitch(db);
}

/**
 * Stops all sending immediately: the dispatcher and every injector check the Redis flag
 * before each message, and KumoMTA suspends everything already queued.
 */
export async function setKillSwitch(
  deps: CampaignDeps,
  actor: Actor,
  input: z.infer<typeof killSwitchSchema>,
) {
  const value = {
    active: input.active,
    reason: input.reason ?? null,
    changedBy: actor.user.email,
    changedAt: new Date().toISOString(),
  };
  await deps.db.appSetting.upsert({
    where: { key: KILL_SWITCH_SETTING },
    update: { value, updatedById: actor.user.id },
    create: { key: KILL_SWITCH_SETTING, value, updatedById: actor.user.id },
  });
  await deps.redis.set(KILL_SWITCH_KEY, input.active ? "1" : "0");
  await notify({
    key: `kill-switch:${input.active ? "on" : "off"}:${value.changedAt}`,
    severity: input.active ? "critical" : "info",
    subject: input.active
      ? "Kill switch ON: all sending stopped"
      : "Kill switch off: sending resumed",
    body: `${input.active ? "Turned on" : "Turned off"} by ${actor.user.email}${input.reason ? `: ${input.reason}` : ""}.`,
  });

  const suspensionKey = "ems:mta-suspend:all";
  try {
    if (input.active) {
      const id = await suspendInMta(
        deps.mta,
        {},
        `kill switch: ${input.reason ?? "no reason given"}`,
      );
      await deps.redis.set(suspensionKey, id);
    } else {
      const id = await deps.redis.get(suspensionKey);
      if (id) {
        await cancelMtaSuspension(deps.mta, id);
        await deps.redis.del(suspensionKey);
      }
    }
  } catch (err) {
    logger.error("kill switch: MTA suspension call failed (EMS-side stop still active)", { err });
  }
  await audit(deps.db, {
    actorId: actor.user.id,
    action: input.active ? "sending.kill_switch_on" : "sending.kill_switch_off",
    entityType: "app_setting",
    entityId: KILL_SWITCH_SETTING,
    metadata: { reason: input.reason ?? null },
    ip: actor.ip,
  });
  return value;
}

// ───────────── Test send ─────────────

/**
 * Sends the campaign as it will look to the given addresses, which must all be on the
 * admin-managed allowlist. Not a Message row: opens/clicks from test sends are ignored.
 */
export async function testSend(
  deps: CampaignDeps & { tokenSecret: string; trackingBase: string },
  actor: Actor,
  id: string,
  input: z.infer<typeof testSendSchema>,
) {
  const campaign = await deps.db.campaign.findUnique({
    where: { id },
    include: { template: { include: { brand: true } } },
  });
  if (!campaign) throw notFound("Campaign");
  const result = await sendTestMessages(deps, {
    template: campaign.template,
    subject: campaign.subject,
    preheader: campaign.preheader,
    trackOpens: campaign.trackOpens,
    trackClicks: campaign.trackClicks,
    campaignId: campaign.id,
    emails: input.emails,
    firstName: input.firstName,
  });
  await audit(deps.db, {
    actorId: actor.user.id,
    action: "campaign.test_send",
    entityType: "campaign",
    entityId: id,
    metadata: { to: input.emails, pair: result.pair },
    ip: actor.ip,
  });
  return result;
}
