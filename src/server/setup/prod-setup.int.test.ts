import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { generateDkimKey, syncDkimKeys } from "@/server/dkim/keys";
import { applyRegistration, planRegistration, type PairFile } from "@/server/pairs/register";
import { DEFAULT_WARMUP_PLAN_NAME, DEFAULT_WARMUP_STAGES } from "@/server/warmup/default-plan";
import { applyBootstrap, brandFileSchema, planBootstrap } from "./bootstrap";

const tag = randomUUID().slice(0, 8);
const brandFile = brandFileSchema.parse({
  brands: [
    { slug: `b-${tag}`, name: "Brand A", fromName: "Brand A" },
    {
      slug: `c-${tag}`,
      name: "Brand C",
      fromName: "Brand C",
      replyTo: "Reply@Example.com",
      postalAddress: "1 Example Street",
    },
  ],
});
// High pair numbers so fixture pairs (random large numbers) never collide.
const base = 9_000 + Math.floor(Math.random() * 900);
const pairFile = (overrides: Partial<PairFile["pairs"][number]> = {}): PairFile => ({
  pairs: [
    { number: base, ip: `192.0.2.${base % 250}`, domain: `p1-${tag}.test` },
    {
      number: base + 1,
      ip: `198.51.100.${base % 250}`,
      domain: `p2-${tag}.test`,
      brand: `b-${tag}`,
      ...overrides,
    },
  ],
});

let dir = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "ems-dkim-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
  await prisma.$disconnect();
});

describe("prod bootstrap", () => {
  it("creates brands and the default plan, then reports everything unchanged", async () => {
    const first = await planBootstrap(prisma, brandFile, { updatePlan: false });
    expect(first.brands.map((b) => b.action)).toEqual(["create", "create"]);
    await applyBootstrap(prisma, brandFile, first);

    const again = await planBootstrap(prisma, brandFile, { updatePlan: false });
    expect(again.brands.map((b) => b.action)).toEqual(["unchanged", "unchanged"]);
    expect(again.warmupPlan.action).toBe("unchanged");
    expect(again.otherDefaults).toEqual([]);

    const plan = await prisma.warmupPlan.findUniqueOrThrow({
      where: { name: DEFAULT_WARMUP_PLAN_NAME },
      include: { stages: { orderBy: { dayFrom: "asc" } } },
    });
    expect(plan.isDefault).toBe(true);
    expect(plan.stages).toHaveLength(DEFAULT_WARMUP_STAGES.length);
    expect(plan.stages.at(-1)).toMatchObject({ dayFrom: 36, dayTo: null, dailyCap: 35_000 });
    const c = await prisma.brand.findUniqueOrThrow({ where: { slug: `c-${tag}` } });
    expect(c.replyTo).toBe("reply@example.com");
  });

  it("shows field changes for an existing brand", async () => {
    const changed = brandFileSchema.parse({
      brands: [{ ...brandFile.brands.at(0), fromName: "Brand A News" }],
    });
    const plan = await planBootstrap(prisma, changed, { updatePlan: false });
    expect(plan.brands[0]?.action).toBe("update");
    expect(plan.brands[0]?.changes.join()).toContain("fromName");
  });
});

describe("pair registration", () => {
  it("refuses reserved IPs unless allowed", async () => {
    const plan = await planRegistration(prisma, pairFile());
    expect(plan.ok).toBe(false);
    expect(plan.rows[0]?.errors.join()).toContain("not a public IPv4");
  });

  it("refuses duplicates, bad hostnames and unknown brands", async () => {
    const file = pairFile({
      ip: `192.0.2.${base % 250}`,
      hostname: "mail.other.test",
      brand: "nope",
    });
    const plan = await planRegistration(prisma, file, { allowReservedIps: true });
    const errors = plan.rows[1]?.errors.join(" | ");
    expect(errors).toContain("also used by row 1");
    expect(errors).toContain("must be one label under");
    expect(errors).toContain('brand "nope" does not exist');
  });

  it("creates DRAFT pairs with the default plan, then reports them unchanged", async () => {
    const plan = await planRegistration(prisma, pairFile(), { allowReservedIps: true });
    expect(plan.ok).toBe(true);
    const defaultPlan = await prisma.warmupPlan.findFirstOrThrow({ where: { isDefault: true } });
    const created = await applyRegistration(prisma, plan, {
      warmupPlanId: defaultPlan.id,
      source: "test",
    });
    expect(created).toEqual([base, base + 1]);

    const pair = await prisma.sendingPair.findUniqueOrThrow({
      where: { number: base + 1 },
      include: { domain: true, brand: true },
    });
    expect(pair).toMatchObject({
      status: "DRAFT",
      hostname: `mail${base + 1}.p2-${tag}.test`,
      warmupPlanId: defaultPlan.id,
    });
    expect(pair.domain.status).toBe("PENDING_DNS");
    expect(pair.brand?.slug).toBe(`b-${tag}`);
    expect(
      await prisma.auditLog.count({ where: { action: "pair.register", entityId: pair.id } }),
    ).toBe(1);

    const again = await planRegistration(prisma, pairFile(), { allowReservedIps: true });
    expect(again.rows.map((r) => r.action)).toEqual(["unchanged", "unchanged"]);
  });

  it("reports an existing pair that differs instead of changing it", async () => {
    const plan = await planRegistration(prisma, pairFile({ brand: null }), {
      allowReservedIps: true,
    });
    expect(plan.ok).toBe(false);
    expect(plan.rows[1]?.errors.join()).toContain("already exists and differs (brand is");
    await expect(
      applyRegistration(prisma, plan, { warmupPlanId: null, source: "test" }),
    ).rejects.toThrow();
  });
});

describe("DKIM key sync", () => {
  it("generates missing keys once, never overwrites, and stores the public key", async () => {
    const d1 = `p1-${tag}.test`;
    const dry = await syncDkimKeys(prisma, { dir, domain: d1, apply: false });
    expect(dry).toEqual([expect.objectContaining({ domain: d1, action: "generate" })]);

    await syncDkimKeys(prisma, { dir, domain: d1, apply: true });
    const file = join(dir, `${d1}.key`);
    const pem = await readFile(file, "utf8");
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
    const domain = await prisma.sendingDomain.findUniqueOrThrow({ where: { name: d1 } });
    expect(domain.dkimPublicKey).toMatch(/^MIIBIjAN/);

    const again = await syncDkimKeys(prisma, { dir, domain: d1, apply: true });
    expect(again[0]?.action).toBe("unchanged");
    expect(await readFile(file, "utf8")).toBe(pem);
  });

  it("adopts an existing key file and flags a DB key that differs", async () => {
    const d2 = `p2-${tag}.test`;
    await writeFile(join(dir, `${d2}.key`), generateDkimKey().privatePem, { mode: 0o600 });
    expect((await syncDkimKeys(prisma, { dir, domain: d2, apply: true }))[0]?.action).toBe(
      "store-public",
    );

    await prisma.sendingDomain.update({ where: { name: d2 }, data: { dkimPublicKey: "stale" } });
    expect((await syncDkimKeys(prisma, { dir, domain: d2, apply: false }))[0]?.action).toBe(
      "mismatch",
    );
  });
});
