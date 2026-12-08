"use server";

import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { resolveUnsubscribe, unsubscribe } from "@/server/events/unsubscribe";
import { tokenSecrets } from "@/server/mail/tokens";

/** The visible "Unsubscribe" button. Not done on GET: link scanners prefetch GET URLs. */
export async function confirmUnsubscribe(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "").slice(0, 120);
  const target = await resolveUnsubscribe(prisma, token, tokenSecrets(env()));
  if (target) await unsubscribe(prisma, target, "page");
  redirect(`/u/${encodeURIComponent(token)}?done=1`);
}
