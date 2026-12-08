import type { ImportJob, PrismaClient } from "@prisma/client";
import { parse } from "csv-parse";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { z } from "zod";
import { csvLine } from "@/lib/csv";
import { ApiError, badRequest, conflict, notFound } from "@/server/api/errors";
import { audit } from "@/server/audit";
import type { SessionUser } from "@/server/auth/session";
import { enqueueImport } from "@/server/queue/queues";
import {
  importOptionsSchema,
  mappingSchema,
  suggestMapping,
  type ColumnMapping,
} from "./normalize";
import { deleteUpload, saveUpload, uploadPath } from "./storage";

export const uploadQuerySchema = z.object({
  listId: z.string().uuid(),
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^/\\\0]+$/, "File name must not contain path separators"),
});

export const startImportSchema = z
  .object({ mapping: mappingSchema, options: importOptionsSchema.default({}) })
  .strict();

export const importIdParams = z.object({ id: z.string().uuid() });

const ACCEPTED_TYPES = [
  "text/csv",
  "application/csv",
  "application/vnd.ms-excel",
  "text/plain",
  "application/octet-stream",
];

interface Actor {
  user: SessionUser;
  ip: string;
}

export interface ImportDto {
  id: string;
  listId: string;
  fileName: string;
  fileSize: number;
  status: ImportJob["status"];
  mapping: unknown;
  options: unknown;
  processedRows: number;
  totalRows: number;
  imported: number;
  duplicates: number;
  invalid: number;
  suppressed: number;
  /** 0–100, by bytes read (row count is unknown until the end). */
  progress: number;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export function toImportDto(job: ImportJob): ImportDto {
  const size = Number(job.fileSize);
  const done = job.status === "COMPLETED";
  return {
    id: job.id,
    listId: job.listId,
    fileName: job.fileName,
    fileSize: size,
    status: job.status,
    mapping: job.mapping,
    options: job.options,
    processedRows: job.processedRows,
    totalRows: job.totalRows,
    imported: job.imported,
    duplicates: job.duplicates,
    invalid: job.invalid,
    suppressed: job.suppressed,
    progress: done
      ? 100
      : size > 0
        ? Math.min(99, Math.floor((Number(job.bytesProcessed) / size) * 100))
        : 0,
    error: job.error,
    createdAt: job.createdAt.toISOString(),
    startedAt: job.startedAt?.toISOString() ?? null,
    finishedAt: job.finishedAt?.toISOString() ?? null,
  };
}

/** Header + first rows of a stored CSV, for the column-mapping step. */
async function preview(
  file: string,
  sampleRows = 5,
): Promise<{ columns: string[]; sample: Record<string, string>[] }> {
  const parser = createReadStream(file).pipe(
    parse({
      bom: true,
      trim: true,
      skip_empty_lines: true,
      relax_column_count: true,
      relax_quotes: true,
      to_line: sampleRows + 1,
      max_record_size: 64 * 1024,
    }),
  );
  const lines: string[][] = [];
  for await (const record of parser as AsyncIterable<string[]>) lines.push(record);
  const [header, ...rows] = lines;
  if (!header?.length) throw badRequest("The file has no header row");
  const columns = header.map((h) => h.trim());
  if (new Set(columns).size !== columns.length)
    throw badRequest("Header has duplicate column names");
  return {
    columns,
    sample: rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i] ?? ""]))),
  };
}

export async function createUpload(
  db: PrismaClient,
  config: { uploadDir: string; maxBytes: number },
  actor: Actor,
  input: {
    listId: string;
    fileName: string;
    contentType: string | null;
    /** Declared size; a mismatch with the bytes received means the body was truncated. */
    contentLength: string | null;
    body: ReadableStream<Uint8Array> | null;
  },
) {
  const type = (input.contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (!ACCEPTED_TYPES.includes(type)) throw badRequest("Upload a CSV file (Content-Type text/csv)");
  if (!input.body) throw badRequest("The file is empty");
  const list = await db.contactList.findUnique({
    where: { id: input.listId },
    select: { id: true },
  });
  if (!list) throw notFound("List");

  const id = randomUUID();
  const storagePath = uploadPath(config.uploadDir, id);
  const size = await saveUpload(input.body, storagePath, config.maxBytes);
  if (size === 0) {
    await deleteUpload(storagePath);
    throw badRequest("The file is empty");
  }
  // A proxy or framework that silently truncates bodies must never turn into a partial import.
  const declared = input.contentLength === null ? null : Number(input.contentLength);
  if (declared !== null && Number.isFinite(declared) && declared !== size) {
    await deleteUpload(storagePath);
    throw badRequest(`Upload incomplete: expected ${declared} bytes, received ${size}`);
  }

  let head: Awaited<ReturnType<typeof preview>>;
  try {
    head = await preview(storagePath);
  } catch (error) {
    await deleteUpload(storagePath);
    throw error instanceof ApiError ? error : badRequest("The file is not a readable CSV");
  }

  const job = await db.importJob.create({
    data: {
      id,
      listId: list.id,
      createdById: actor.user.id,
      fileName: input.fileName,
      fileSize: BigInt(size),
      storagePath,
    },
  });
  await audit(db, {
    actorId: actor.user.id,
    action: "import.upload",
    entityType: "import_job",
    entityId: job.id,
    metadata: { fileName: input.fileName, bytes: size, listId: list.id },
    ip: actor.ip,
  });
  return { import: toImportDto(job), ...head, suggestedMapping: suggestMapping(head.columns) };
}

export async function startImport(
  db: PrismaClient,
  actor: Actor,
  id: string,
  input: z.infer<typeof startImportSchema>,
): Promise<ImportDto> {
  const job = await db.importJob.findUnique({ where: { id } });
  if (!job) throw notFound("Import");
  if (job.status !== "UPLOADED") throw conflict(`Import is already ${job.status.toLowerCase()}`);

  const { columns } = await preview(job.storagePath, 0).catch(() => {
    throw conflict("The uploaded file is no longer available; upload it again");
  });
  const unknown = Object.values(input.mapping as ColumnMapping).filter((c) => !columns.includes(c));
  if (unknown.length) throw badRequest(`Unknown column(s): ${unknown.join(", ")}`);

  const brands = new Set((await db.brand.findMany({ select: { slug: true } })).map((b) => b.slug));
  if (input.options.defaultBrand && !brands.has(input.options.defaultBrand)) {
    throw badRequest(`Unknown brand "${input.options.defaultBrand}"`);
  }
  const options = {
    ...input.options,
    defaultSource: input.options.defaultSource ?? `import:${job.fileName}`,
  };

  const updated = await db.importJob.update({
    where: { id },
    data: { mapping: input.mapping, options, status: "PENDING" },
  });
  await enqueueImport(id);
  await audit(db, {
    actorId: actor.user.id,
    action: "import.start",
    entityType: "import_job",
    entityId: id,
    metadata: { mapping: input.mapping, options },
    ip: actor.ip,
  });
  return toImportDto(updated);
}

export async function cancelImport(db: PrismaClient, actor: Actor, id: string): Promise<ImportDto> {
  const result = await db.importJob.updateMany({
    where: { id, status: { in: ["UPLOADED", "PENDING", "RUNNING"] } },
    data: { status: "CANCELLED" },
  });
  const job = await db.importJob.findUnique({ where: { id } });
  if (!job) throw notFound("Import");
  if (result.count === 0) throw conflict(`Import is already ${job.status.toLowerCase()}`);
  // A queued/uploaded file is never processed now; a running import deletes it when it stops.
  if (job.startedAt === null) await deleteUpload(job.storagePath);
  await audit(db, {
    actorId: actor.user.id,
    action: "import.cancel",
    entityType: "import_job",
    entityId: id,
    ip: actor.ip,
  });
  return toImportDto(job);
}

export async function getImport(db: PrismaClient, id: string): Promise<ImportDto> {
  const job = await db.importJob.findUnique({ where: { id } });
  if (!job) throw notFound("Import");
  return toImportDto(job);
}

export async function listImports(db: PrismaClient, listId?: string): Promise<ImportDto[]> {
  const jobs = await db.importJob.findMany({
    where: listId ? { listId } : {},
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return jobs.map(toImportDto);
}

/** Row errors as a CSV stream (formula-safe), read from the DB in pages. */
export function importErrorsCsv(db: PrismaClient, importJobId: string): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let cursor: bigint | undefined;
  let headerSent = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!headerSent) {
        headerSent = true;
        controller.enqueue(encoder.encode(csvLine(["row", "email", "reason"])));
        return;
      }
      const page = await db.importRowError.findMany({
        where: { importJobId, ...(cursor ? { id: { gt: cursor } } : {}) },
        orderBy: { id: "asc" },
        take: 5_000,
      });
      if (!page.length) {
        controller.close();
        return;
      }
      cursor = page[page.length - 1]?.id;
      controller.enqueue(
        encoder.encode(page.map((e) => csvLine([e.rowNumber, e.email, e.reason])).join("")),
      );
    },
  });
}
