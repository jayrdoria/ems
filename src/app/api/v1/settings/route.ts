import { z } from "zod";
import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";
import { getAllSettings, setSetting, settingKeySchema } from "@/server/settings/service";

export const GET = apiRoute({ access: "admin" }, async () => ({
  settings: await getAllSettings(prisma),
}));

export const PUT = apiRoute(
  { access: "admin", body: z.object({ key: settingKeySchema, value: z.unknown() }).strict() },
  async (ctx) => ({
    key: ctx.body.key,
    value: await setSetting(prisma, { user: ctx.user, ip: ctx.ip }, ctx.body.key, ctx.body.value),
  }),
);
