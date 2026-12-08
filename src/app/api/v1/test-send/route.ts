import { prisma } from "@/lib/db";
import { apiRoute } from "@/server/api/handler";
import { getSetting } from "@/server/settings/service";

/** The addresses test sends may go to (admins edit them in Settings). */
export const GET = apiRoute({ access: "user" }, async () => ({
  allowlist: await getSetting(prisma, "testSend.allowlist"),
}));
