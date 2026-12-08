import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";

afterAll(async () => {
  await prisma.$disconnect();
});

function isCheckViolation(error: unknown, constraint: string): boolean {
  return String(error).includes(constraint);
}

describe("database constraints", () => {
  it("rejects a contact email that is not lowercase", async () => {
    await expect(prisma.contact.create({ data: { email: "Mixed@Example.com" } })).rejects.toSatisfy(
      (e) => isCheckViolation(e, "contact_email_normalized"),
    );
  });

  it("rejects a contact email with surrounding whitespace", async () => {
    await expect(prisma.contact.create({ data: { email: " a@example.com" } })).rejects.toSatisfy(
      (e) => isCheckViolation(e, "contact_email_normalized"),
    );
  });

  it("enforces unique contact email", async () => {
    await prisma.contact.create({ data: { email: "dup@example.com" } });
    await expect(prisma.contact.create({ data: { email: "dup@example.com" } })).rejects.toSatisfy(
      (e) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002",
    );
  });

  it("rejects a non-lowercase suppression email", async () => {
    await expect(
      prisma.suppression.create({ data: { email: "X@example.com", reason: "MANUAL" } }),
    ).rejects.toSatisfy((e) => isCheckViolation(e, "suppression_email_normalized"));
  });
});

describe("event partitioning", () => {
  it("routes an event into the current month's partition", async () => {
    const id = randomUUID();
    await prisma.event.create({ data: { id, occurredAt: new Date(), type: "OPEN" } });
    const rows = await prisma.$queryRaw<{ partition: string }[]>`
      SELECT tableoid::regclass::text AS partition FROM event WHERE id = ${id}::uuid`;
    const now = new Date();
    const expected = `event_partitions.event_${now.getUTCFullYear()}_${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    expect(rows[0]?.partition).toBe(expected);
  });

  it("deduplicates on (dedupe_key, occurred_at)", async () => {
    const occurredAt = new Date();
    const data = { occurredAt, type: "DELIVERED" as const, dedupeKey: "k-1" };
    await prisma.event.create({ data: { id: randomUUID(), ...data } });
    const result = await prisma.event.createMany({
      data: [{ id: randomUUID(), ...data }],
      skipDuplicates: true,
    });
    expect(result.count).toBe(0);
  });

  it("ensure_event_partitions is idempotent and creates missing months", async () => {
    const far = "2030-01-01";
    const [first] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT ensure_event_partitions(${far}::date, ${far}::date) AS n`;
    const [second] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT ensure_event_partitions(${far}::date, ${far}::date) AS n`;
    expect(first?.n).toBe(1);
    expect(second?.n).toBe(0);
  });
});
