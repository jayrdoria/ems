import type { PrismaClient } from "@prisma/client";
import { audit } from "@/server/audit";
import { compileTemplate, type CompiledTemplate } from "@/server/mail/compile";

/**
 * Compiled templates are cached per (template, version): compiling parses the HTML once,
 * rendering each recipient is then string concatenation.
 */
const compiledCache = new Map<string, CompiledTemplate>();

export function compiledFor(template: {
  id: string;
  updatedAt: Date;
  html: string;
  text: string;
  brand: { name: string; postalAddress: string | null };
}): CompiledTemplate {
  const key = `${template.id}:${template.updatedAt.getTime()}`;
  let compiled = compiledCache.get(key);
  if (!compiled) {
    compiled = compileTemplate({
      html: template.html,
      text: template.text,
      brandName: template.brand.name,
      postalAddress: template.brand.postalAddress,
    });
    if (compiledCache.size > 200) compiledCache.clear();
    compiledCache.set(key, compiled);
  }
  return compiled;
}

/**
 * SCHEDULED → SENDING: snapshot the recipients (list members, active, not suppressed) as
 * QUEUED messages and store the tracked links. Idempotent: re-running adds nothing.
 * Returns the number of recipients, or null if the campaign was not in SCHEDULED state.
 */
export async function planCampaign(
  db: PrismaClient,
  campaignId: string,
  now: Date,
): Promise<number | null> {
  return db.$transaction(
    async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM campaign WHERE id = ${campaignId}::uuid AND status = 'SCHEDULED' FOR UPDATE`;
      if (!locked.length) return null;

      const campaign = await tx.campaign.findUniqueOrThrow({
        where: { id: campaignId },
        include: { template: { include: { brand: true } } },
      });
      const compiled = compiledFor(campaign.template);
      await tx.campaignLink.deleteMany({ where: { campaignId } });
      if (compiled.links.length) {
        await tx.campaignLink.createMany({
          data: compiled.links.map((l) => ({ campaignId, position: l.position, url: l.url })),
        });
      }

      await tx.$executeRaw`
        INSERT INTO message (id, campaign_id, contact_id, email, status, created_at)
        SELECT uuidv7(), ${campaignId}::uuid, c.id, c.email, 'QUEUED', now()
        FROM list_membership lm
        JOIN contact c ON c.id = lm.contact_id
        WHERE lm.list_id = ${campaign.listId}::uuid
          AND c.status = 'ACTIVE'
          AND NOT EXISTS (SELECT 1 FROM suppression s WHERE s.email = c.email)
        ON CONFLICT (campaign_id, contact_id) DO NOTHING`;
      const recipients = await tx.message.count({ where: { campaignId } });

      await tx.campaign.update({
        where: { id: campaignId },
        data: {
          status: "SENDING",
          startedAt: campaign.startedAt ?? now,
          totalRecipients: recipients,
        },
      });
      await audit(tx, {
        action: "campaign.start",
        entityType: "campaign",
        entityId: campaignId,
        metadata: { recipients, trackedLinks: compiled.links.length },
      });
      return recipients;
    },
    { timeout: 300_000, maxWait: 10_000 },
  );
}
