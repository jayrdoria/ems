import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { audit } from "@/server/audit";
import { DEFAULT_WARMUP_PLAN_NAME, DEFAULT_WARMUP_STAGES } from "@/server/warmup/default-plan";

/**
 * Production base data (`pnpm prod:bootstrap`): brands from a JSON file and the default warmup
 * plan. Never creates contacts, lists, campaigns or pairs. Idempotent: a second run reports
 * everything unchanged. Brand fields that are still placeholders (OQ-8: Reply-To, postal address)
 * are allowed here and reported by `pnpm golive:check`.
 */

export const brandFileSchema = z
  .object({
    brands: z
      .array(
        z
          .object({
            slug: z
              .string()
              .trim()
              .toLowerCase()
              .regex(/^[a-z0-9-]{1,40}$/),
            name: z.string().trim().min(1).max(100),
            fromName: z.string().trim().min(1).max(100),
            /** <local>@<pair domain> */
            fromLocalPart: z
              .string()
              .trim()
              .toLowerCase()
              .regex(/^[a-z0-9._-]{1,64}$/)
              .default("news"),
            replyTo: z.string().trim().toLowerCase().email().nullable().default(null),
            postalAddress: z.string().trim().min(1).max(300).nullable().default(null),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict();

export type BrandFile = z.infer<typeof brandFileSchema>;
type BrandInput = BrandFile["brands"][number];
const BRAND_FIELDS = ["name", "fromName", "fromLocalPart", "replyTo", "postalAddress"] as const;

export interface BootstrapPlan {
  brands: { slug: string; action: "create" | "update" | "unchanged"; changes: string[] }[];
  warmupPlan: { name: string; action: "create" | "unchanged" | "differs" | "update" };
  /** Other plans currently flagged default that would lose the flag. */
  otherDefaults: string[];
}

function stagesEqual(
  a: readonly { dayFrom: number; dayTo: number | null; dailyCap: number }[],
  b: readonly { dayFrom: number; dayTo: number | null; dailyCap: number }[],
): boolean {
  const key = (s: { dayFrom: number; dayTo: number | null; dailyCap: number }) =>
    `${s.dayFrom}-${s.dayTo ?? "∞"}:${s.dailyCap}`;
  return a.map(key).sort().join() === b.map(key).sort().join();
}

/** Read-only comparison of the file + default plan against the database. */
export async function planBootstrap(
  db: PrismaClient,
  file: BrandFile,
  opts: { updatePlan: boolean },
): Promise<BootstrapPlan> {
  const existing = await db.brand.findMany({
    where: { slug: { in: file.brands.map((b) => b.slug) } },
  });
  const brands = file.brands.map((b) => {
    const current = existing.find((e) => e.slug === b.slug);
    if (!current) return { slug: b.slug, action: "create" as const, changes: [] };
    const changes = BRAND_FIELDS.filter((f) => (current[f] ?? null) !== (b[f] ?? null)).map(
      (f) => `${f}: ${JSON.stringify(current[f] ?? null)} → ${JSON.stringify(b[f] ?? null)}`,
    );
    return {
      slug: b.slug,
      action: changes.length ? ("update" as const) : ("unchanged" as const),
      changes,
    };
  });

  const plan = await db.warmupPlan.findUnique({
    where: { name: DEFAULT_WARMUP_PLAN_NAME },
    include: { stages: true },
  });
  let planAction: BootstrapPlan["warmupPlan"]["action"] = "create";
  if (plan) {
    if (stagesEqual(plan.stages, DEFAULT_WARMUP_STAGES)) planAction = "unchanged";
    else planAction = opts.updatePlan ? "update" : "differs";
  }
  const otherDefaults = (
    await db.warmupPlan.findMany({
      where: { isDefault: true, name: { not: DEFAULT_WARMUP_PLAN_NAME } },
      select: { name: true },
    })
  ).map((p) => p.name);

  return {
    brands,
    warmupPlan: { name: DEFAULT_WARMUP_PLAN_NAME, action: planAction },
    otherDefaults,
  };
}

export async function applyBootstrap(
  db: PrismaClient,
  file: BrandFile,
  plan: BootstrapPlan,
): Promise<{ warmupPlanId: string }> {
  return db.$transaction(async (tx) => {
    for (const b of plan.brands) {
      if (b.action === "unchanged") continue;
      const input = file.brands.find((x) => x.slug === b.slug) as BrandInput;
      const data = {
        name: input.name,
        fromName: input.fromName,
        fromLocalPart: input.fromLocalPart,
        replyTo: input.replyTo,
        postalAddress: input.postalAddress,
      };
      const brand = await tx.brand.upsert({
        where: { slug: input.slug },
        update: data,
        create: { slug: input.slug, ...data },
      });
      await audit(tx, {
        action: b.action === "create" ? "brand.create" : "brand.update",
        entityType: "brand",
        entityId: brand.id,
        metadata: { source: "cli:prod-bootstrap", changes: b.changes },
      });
    }

    const warmup = await tx.warmupPlan.upsert({
      where: { name: DEFAULT_WARMUP_PLAN_NAME },
      update: { isDefault: true },
      create: { name: DEFAULT_WARMUP_PLAN_NAME, isDefault: true },
    });
    if (plan.warmupPlan.action === "create" || plan.warmupPlan.action === "update") {
      await tx.warmupStage.deleteMany({ where: { planId: warmup.id } });
      await tx.warmupStage.createMany({
        data: DEFAULT_WARMUP_STAGES.map((s) => ({ ...s, planId: warmup.id })),
      });
      await audit(tx, {
        action: plan.warmupPlan.action === "create" ? "warmup_plan.create" : "warmup_plan.update",
        entityType: "warmup_plan",
        entityId: warmup.id,
        metadata: { source: "cli:prod-bootstrap", stages: DEFAULT_WARMUP_STAGES.length },
      });
    }
    await tx.warmupPlan.updateMany({
      where: { isDefault: true, id: { not: warmup.id } },
      data: { isDefault: false },
    });
    return { warmupPlanId: warmup.id };
  });
}
