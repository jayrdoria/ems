import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { importsQueue } from "@/server/queue/queues";
import { processImport } from "./process";
import { uploadPath } from "./storage";

let sessionUserId: string | null = null;
vi.mock("@/auth", () => ({
  auth: async () => (sessionUserId ? { user: { id: sessionUserId } } : null),
}));

const importsRoute = await import("@/app/api/v1/imports/route");
const importRoute = await import("@/app/api/v1/imports/[id]/route");
const startRoute = await import("@/app/api/v1/imports/[id]/start/route");
const errorsRoute = await import("@/app/api/v1/imports/[id]/errors/route");

const tag = randomUUID().slice(0, 8);
let listId = "";

const MAPPING = {
  email: "email",
  first_name: "first_name",
  brand: "brand",
  consent_date: "consent_date",
};

async function makeJob(csv: string) {
  const id = randomUUID();
  const path = uploadPath(env().UPLOAD_DIR, id);
  await mkdir(env().UPLOAD_DIR, { recursive: true });
  await writeFile(path, csv);
  await prisma.importJob.create({
    data: {
      id,
      listId,
      fileName: "t.csv",
      fileSize: BigInt(Buffer.byteLength(csv)),
      storagePath: path,
      mapping: MAPPING,
      options: { rejectRoleAccounts: true, defaultBrand: "brand-a", defaultSource: "import:t.csv" },
      status: "PENDING",
    },
  });
  return { id, path };
}

beforeAll(async () => {
  await prisma.brand.upsert({
    where: { slug: "brand-a" },
    update: {},
    create: { slug: "brand-a", name: "Brand A", fromName: "Brand A" },
  });
  listId = (await prisma.contactList.create({ data: { name: `Import ${tag}` } })).id;
  await prisma.suppression.create({
    data: { email: `blocked-${tag}@example.com`, reason: "UNSUBSCRIBE" },
  });
  sessionUserId = (await prisma.user.create({ data: { email: `importer-${tag}@company.test` } }))
    .id;
});

afterAll(async () => {
  await importsQueue().close();
  await prisma.$disconnect();
});

const CSV = [
  "email,first_name,brand,consent_date",
  `A-${tag}@Example.com,Alice,,2026-01-01`,
  `b-${tag}@example.com,Bob,brand-a,`,
  `a-${tag}@example.com,Alice again,,`, // in-file duplicate (different case)
  `not-an-email,X,,`,
  `blocked-${tag}@example.com,Blocked,,`, // suppressed
  `c-${tag}@example.com,Carl,acme,`, // unknown brand
  `info-${tag}@example.com,Role,,`, // role account? no: local part is info-<tag>
  `info@example.com,Role,,`, // role account → rejected
  `d-${tag}@example.com,"Dee, with comma",,2026-02-30`, // impossible date
  `e-${tag}@example.com,Eve,,`,
].join("\n");

describe("processImport", () => {
  it("imports valid rows and reports every category", async () => {
    const { id, path } = await makeJob(CSV);
    const result = await processImport(prisma, id, { batchSize: 3 });

    expect(result).toMatchObject({
      status: "COMPLETED",
      processedRows: 10,
      imported: 4, // a, b, info-<tag>, e
      duplicates: 1,
      suppressed: 1,
      invalid: 4, // not-an-email, acme brand, info@, impossible date
    });
    const job = await prisma.importJob.findUniqueOrThrow({ where: { id } });
    expect(job).toMatchObject({ status: "COMPLETED", totalRows: 10, imported: 4, invalid: 4 });
    expect(existsSync(path)).toBe(false); // upload deleted after processing

    const errors = await prisma.importRowError.findMany({
      where: { importJobId: id },
      orderBy: { rowNumber: "asc" },
    });
    expect(errors.map((e) => e.rowNumber)).toEqual([5, 7, 9, 10]);

    const alice = await prisma.contact.findUniqueOrThrow({
      where: { email: `a-${tag}@example.com` },
    });
    expect(alice).toMatchObject({
      firstName: "Alice",
      brandSlugs: ["brand-a"],
      source: "import:t.csv",
    });
    expect(alice.consentAt?.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(
      await prisma.contact.findUnique({ where: { email: `blocked-${tag}@example.com` } }),
    ).toBeNull();
  });

  it("is idempotent: re-importing the same file adds nothing", async () => {
    const { id } = await makeJob(CSV);
    const result = await processImport(prisma, id, { batchSize: 4 });
    expect(result).toMatchObject({ imported: 0, duplicates: 5, suppressed: 1, invalid: 4 });
    expect(await prisma.listMembership.count({ where: { listId } })).toBe(4);
  });

  it("merges fields without blanking existing values", async () => {
    const { id } = await makeJob(
      ["email,first_name,brand,consent_date", `a-${tag}@example.com,,,2026-03-01`].join("\n"),
    );
    await processImport(prisma, id);
    const alice = await prisma.contact.findUniqueOrThrow({
      where: { email: `a-${tag}@example.com` },
    });
    expect(alice.firstName).toBe("Alice"); // empty cell did not blank it
    expect(alice.consentAt?.toISOString()).toBe("2026-03-01T00:00:00.000Z"); // newer value wins
  });

  it("skips a job that is not PENDING (double delivery is safe)", async () => {
    const { id } = await makeJob(CSV);
    await prisma.importJob.update({ where: { id }, data: { status: "CANCELLED" } });
    expect((await processImport(prisma, id)).status).toBe("SKIPPED");
  });

  it("fails cleanly on a malformed CSV", async () => {
    const { id, path } = await makeJob('email,first_name\n"unterminated@example.com,x\n');
    const result = await processImport(prisma, id);
    expect(result.status).toBe("FAILED");
    const job = await prisma.importJob.findUniqueOrThrow({ where: { id } });
    expect(job.error).toMatch(/^CSV error/);
    expect(existsSync(path)).toBe(false);
  });
});

describe("import API flow", () => {
  const ctx = (params: Record<string, string> = {}) => ({ params: Promise.resolve(params) });

  it("upload → preview → start (queued) → process → progress → errors CSV", async () => {
    const csv = [
      "Email,First Name,Notes",
      `api1-${tag}@example.com,Ann,=HYPERLINK("x")`,
      "bad,Bad,",
    ].join("\n");
    const upload = await importsRoute.POST(
      new NextRequest(
        `http://localhost/api/v1/imports?listId=${listId}&fileName=${encodeURIComponent("my list.csv")}`,
        { method: "POST", body: csv, headers: { "content-type": "text/csv" } },
      ),
      ctx(),
    );
    expect(upload.status).toBe(201);
    const uploaded = await upload.json();
    expect(uploaded.columns).toEqual(["Email", "First Name", "Notes"]);
    expect(uploaded.suggestedMapping).toEqual({ email: "Email", first_name: "First Name" });
    expect(uploaded.import.status).toBe("UPLOADED");
    const id: string = uploaded.import.id;

    const badStart = await startRoute.POST(
      new NextRequest("http://localhost", {
        method: "POST",
        body: JSON.stringify({ mapping: { email: "Nope" } }),
        headers: { "content-type": "application/json" },
      }),
      ctx({ id }),
    );
    expect(badStart.status).toBe(400);

    const start = await startRoute.POST(
      new NextRequest("http://localhost", {
        method: "POST",
        body: JSON.stringify({ mapping: uploaded.suggestedMapping }),
        headers: { "content-type": "application/json" },
      }),
      ctx({ id }),
    );
    expect(start.status).toBe(200);
    expect((await start.json()).import.status).toBe("PENDING");
    expect(await importsQueue().getJob(id)).toBeDefined();

    await processImport(prisma, id); // what the worker does

    const progress = await (
      await importRoute.GET(new NextRequest("http://localhost"), ctx({ id }))
    ).json();
    expect(progress.import).toMatchObject({
      status: "COMPLETED",
      imported: 1,
      invalid: 1,
      progress: 100,
    });

    const errors = await errorsRoute.GET(new NextRequest("http://localhost"), ctx({ id }));
    expect(errors.headers.get("content-disposition")).toContain("my_list-errors.csv");
    expect(await errors.text()).toBe("row,email,reason\r\n3,bad,Invalid email address\r\n");

    const again = await startRoute.POST(
      new NextRequest("http://localhost", {
        method: "POST",
        body: JSON.stringify({ mapping: uploaded.suggestedMapping }),
        headers: { "content-type": "application/json" },
      }),
      ctx({ id }),
    );
    expect(again.status).toBe(409);
  });

  it("rejects a non-CSV upload and a path-like file name", async () => {
    const notCsv = await importsRoute.POST(
      new NextRequest(`http://localhost/api/v1/imports?listId=${listId}&fileName=x.json`, {
        method: "POST",
        body: "{}",
        headers: { "content-type": "application/json" },
      }),
      ctx(),
    );
    expect(notCsv.status).toBe(400);
    const traversal = await importsRoute.POST(
      new NextRequest(
        `http://localhost/api/v1/imports?listId=${listId}&fileName=..%2F..%2Fetc%2Fpasswd`,
        {
          method: "POST",
          body: "email\n",
          headers: { "content-type": "text/csv" },
        },
      ),
      ctx(),
    );
    expect(traversal.status).toBe(400);
  });
});
