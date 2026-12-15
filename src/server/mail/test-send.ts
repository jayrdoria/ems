import { randomUUID } from "node:crypto";
import type { Brand, PrismaClient, Template } from "@prisma/client";
import { z } from "zod";
import { conflict, forbidden } from "@/server/api/errors";
import { compiledFor } from "@/server/dispatch/plan";
import { injectMessage, type MtaConfig } from "@/server/mta/client";
import { getSetting } from "@/server/settings/service";
import { buildMessage, trackingBaseUrl } from "./build";

export const testSendSchema = z
  .object({
    emails: z.array(z.string().trim().toLowerCase().email()).min(1).max(5),
    firstName: z.string().trim().max(100).optional(),
  })
  .strict();

export interface TestSendDeps {
  db: PrismaClient;
  mta: MtaConfig;
  tokenSecret: string;
  trackingBase: string;
}

/**
 * Sends one message per address exactly as a campaign would (same builder, real pair, DKIM),
 * to allowlisted addresses only (the team's own inboxes). Not stored as a Message, so opens
 * and clicks of test sends are ignored. Links point straight to their target: a click-tracking
 * link resolves through the stored Message, which a test send does not have (it would 404).
 * Subject is prefixed "[TEST]".
 */
export async function sendTestMessages(
  deps: TestSendDeps,
  input: {
    template: Template & { brand: Brand };
    subject: string;
    preheader: string | null;
    trackOpens: boolean;
    /** For Feedback-ID / X-Campaign; a random id for template-only tests. */
    campaignId: string;
    emails: string[];
    firstName?: string;
  },
): Promise<{ sent: number; pair: number }> {
  const allowlist = new Set(await getSetting(deps.db, "testSend.allowlist"));
  const blocked = input.emails.filter((e) => !allowlist.has(e));
  if (blocked.length) throw forbidden(`Not on the test-send allowlist: ${blocked.join(", ")}`);

  const brand = input.template.brand;
  const pair = await deps.db.sendingPair.findFirst({
    where: { status: "ACTIVE", OR: [{ brandId: brand.id }, { brandId: null }] },
    include: { domain: true },
    orderBy: { number: "asc" },
  });
  if (!pair) throw conflict("No active sending pair is available for this brand");

  const compiled = compiledFor(input.template);
  for (const email of input.emails) {
    const messageId = randomUUID();
    const built = await buildMessage(compiled, {
      messageId,
      campaign: {
        id: input.campaignId,
        subject: `[TEST] ${input.subject}`,
        preheader: input.preheader,
        trackOpens: input.trackOpens,
        trackClicks: false,
      },
      brand: {
        slug: brand.slug,
        name: brand.name,
        fromName: brand.fromName,
        fromLocalPart: brand.fromLocalPart,
        replyTo: brand.replyTo,
        postalAddress: brand.postalAddress,
      },
      pair: { number: pair.number, domain: pair.domain.name, hostname: pair.hostname },
      contact: { email, firstName: input.firstName ?? null, lastName: null },
      trackingBaseUrl: trackingBaseUrl(deps.trackingBase, pair.domain.name),
      tokenSecret: deps.tokenSecret,
    });
    await injectMessage(deps.mta, {
      envelopeFrom: built.envelope.from,
      to: email,
      raw: built.raw,
      emsId: messageId,
    });
  }
  return { sent: input.emails.length, pair: pair.number };
}
