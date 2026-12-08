import { randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { notFound } from "@/server/api/errors";
import { apiRoute } from "@/server/api/handler";
import { audit } from "@/server/audit";
import { mtaConfig } from "@/server/campaigns/deps";
import { sendTestMessages, testSendSchema } from "@/server/mail/test-send";
import { templateIdParams } from "@/server/templates/service";

const body = testSendSchema.extend({
  subject: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((v) => !/[\r\n]/.test(v), "Must be a single line"),
});

/** Test a template before any campaign exists (allowlisted addresses only). */
export const POST = apiRoute(
  {
    access: "user",
    params: templateIdParams,
    body,
    rateLimit: { name: "test-send", limit: 30, windowMs: 60 * 60_000 },
  },
  async (ctx) => {
    const template = await prisma.template.findUnique({
      where: { id: ctx.params.id },
      include: { brand: true },
    });
    if (!template) throw notFound("Template");
    const result = await sendTestMessages(
      {
        db: prisma,
        mta: mtaConfig(),
        tokenSecret: env().TOKEN_SIGNING_SECRET,
        trackingBase: env().TRACKING_BASE_URL,
      },
      {
        template,
        subject: ctx.body.subject,
        preheader: null,
        trackOpens: true,
        trackClicks: true,
        campaignId: randomUUID(),
        emails: ctx.body.emails,
        firstName: ctx.body.firstName,
      },
    );
    await audit(prisma, {
      actorId: ctx.user.id,
      action: "template.test_send",
      entityType: "template",
      entityId: template.id,
      metadata: { to: ctx.body.emails, pair: result.pair },
      ip: ctx.ip,
    });
    return result;
  },
);
