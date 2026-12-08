import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";
import { getContact, idParams } from "@/server/contacts/service";

export const GET = apiRoute({ access: "user", params: idParams }, async (ctx) => ({
  contact: await getContact(prisma, ctx.params.id),
}));
