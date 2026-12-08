import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { badRequest } from "@/server/api/errors";
import { audit } from "@/server/audit";
import type { SessionUser } from "@/server/auth/session";

/** Admin-editable settings, each validated by its own schema (with defaults). */
export const SETTINGS = {
  /** D6: operator campaigns above `threshold` recipients need admin approval. */
  "campaign.approval": z
    .object({ enabled: z.boolean(), threshold: z.number().int().min(0).max(10_000_000) })
    .default({ enabled: true, threshold: 10_000 }),
  /** Test sends may only go to these addresses (the team's own inboxes). */
  "testSend.allowlist": z.array(z.string().trim().toLowerCase().email()).max(50).default([]),
} as const;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTINGS)[K]>;
export const settingKeySchema = z.enum(Object.keys(SETTINGS) as [SettingKey, ...SettingKey[]]);

export async function getSetting<K extends SettingKey>(
  db: PrismaClient,
  key: K,
): Promise<SettingValue<K>> {
  const row = await db.appSetting.findUnique({ where: { key } });
  const parsed = SETTINGS[key].safeParse(row?.value ?? undefined);
  return (parsed.success ? parsed.data : SETTINGS[key].parse(undefined)) as SettingValue<K>;
}

export async function getAllSettings(db: PrismaClient) {
  const keys = Object.keys(SETTINGS) as SettingKey[];
  return Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await getSetting(db, k)])));
}

export async function setSetting(
  db: PrismaClient,
  actor: { user: SessionUser; ip: string },
  key: SettingKey,
  value: unknown,
) {
  const parsed = SETTINGS[key].safeParse(value);
  if (!parsed.success) throw badRequest(`Invalid value for ${key}`, parsed.error.flatten());
  await db.$transaction(async (tx) => {
    await tx.appSetting.upsert({
      where: { key },
      update: { value: parsed.data, updatedById: actor.user.id },
      create: { key, value: parsed.data, updatedById: actor.user.id },
    });
    await audit(tx, {
      actorId: actor.user.id,
      action: "setting.update",
      entityType: "app_setting",
      entityId: key,
      metadata: { value: parsed.data },
      ip: actor.ip,
    });
  });
  return parsed.data;
}
