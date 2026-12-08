import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";
import { campaignDeps } from "@/server/campaigns/deps";
import { getKillSwitch, killSwitchSchema, setKillSwitch } from "@/server/campaigns/service";

/** Anyone signed in can see whether sending is halted. */
export const GET = apiRoute({ access: "user" }, async () => ({
  killSwitch: await getKillSwitch(prisma),
}));

/** Admins only: halts (or resumes) all sending immediately. */
export const PUT = apiRoute({ access: "admin", body: killSwitchSchema }, async (ctx) => ({
  killSwitch: await setKillSwitch(campaignDeps(), { user: ctx.user, ip: ctx.ip }, ctx.body),
}));
