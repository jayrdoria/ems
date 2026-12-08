import { prisma } from "@/lib/db";
import { apiRoute, noContent } from "@/server/api/handler";
import {
  deleteList,
  getList,
  idParams,
  updateList,
  updateListSchema,
} from "@/server/contacts/service";

export const GET = apiRoute({ access: "user", params: idParams }, async (ctx) => ({
  list: await getList(prisma, ctx.params.id),
}));

export const PATCH = apiRoute(
  { access: "user", params: idParams, body: updateListSchema },
  async (ctx) => ({
    list: await updateList(prisma, { user: ctx.user, ip: ctx.ip }, ctx.params.id, ctx.body),
  }),
);

export const DELETE = apiRoute({ access: "user", params: idParams }, async (ctx) => {
  await deleteList(prisma, { user: ctx.user, ip: ctx.ip }, ctx.params.id);
  return noContent();
});
