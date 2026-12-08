import { z } from "zod";
import { prisma } from "@/lib/db";
import { apiRoute, created } from "@/server/api/handler";
import { createTemplate, createTemplateSchema, listTemplates } from "@/server/templates/service";

const MAX_BODY = 2_000_000; // 512 KB of HTML can roughly double once JSON-escaped

export const GET = apiRoute(
  { access: "user", query: z.object({ brandId: z.string().uuid().optional() }) },
  async (ctx) => ({ templates: await listTemplates(prisma, ctx.query.brandId) }),
);

export const POST = apiRoute(
  { access: "user", body: createTemplateSchema, maxBodyBytes: MAX_BODY },
  async (ctx) => created(await createTemplate(prisma, { user: ctx.user, ip: ctx.ip }, ctx.body)),
);
