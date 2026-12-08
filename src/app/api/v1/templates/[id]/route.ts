import { prisma } from "@/lib/db";
import { apiRoute, noContent } from "@/server/api/handler";
import {
  deleteTemplate,
  getTemplate,
  templateIdParams,
  updateTemplate,
  updateTemplateSchema,
} from "@/server/templates/service";

export const GET = apiRoute({ access: "user", params: templateIdParams }, async (ctx) => ({
  template: await getTemplate(prisma, ctx.params.id),
}));

export const PATCH = apiRoute(
  { access: "user", params: templateIdParams, body: updateTemplateSchema, maxBodyBytes: 2_000_000 },
  async (ctx) => updateTemplate(prisma, { user: ctx.user, ip: ctx.ip }, ctx.params.id, ctx.body),
);

export const DELETE = apiRoute({ access: "user", params: templateIdParams }, async (ctx) => {
  await deleteTemplate(prisma, { user: ctx.user, ip: ctx.ip }, ctx.params.id);
  return noContent();
});
