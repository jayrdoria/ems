import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";
import { updateUser, updateUserSchema, userIdParams } from "@/server/users/service";

export const PATCH = apiRoute(
  { access: "admin", params: userIdParams, body: updateUserSchema },
  async (ctx) => ({
    user: await updateUser(prisma, { user: ctx.user, ip: ctx.ip }, ctx.params.id, ctx.body),
  }),
);
