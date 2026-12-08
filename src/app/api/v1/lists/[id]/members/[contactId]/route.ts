import { prisma } from "@/lib/db";
import { apiRoute, noContent } from "@/server/api/handler";
import { memberParams, removeMember } from "@/server/contacts/service";

export const DELETE = apiRoute({ access: "user", params: memberParams }, async (ctx) => {
  await removeMember(prisma, { user: ctx.user, ip: ctx.ip }, ctx.params.id, ctx.params.contactId);
  return noContent();
});
