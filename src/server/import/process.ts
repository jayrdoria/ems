import type { PrismaClient } from "@prisma/client";
import { parse, CsvError } from "csv-parse";
import { createReadStream } from "node:fs";
import { logger } from "@/lib/logger";
import { deleteUpload } from "./storage";
import {
  importOptionsSchema,
  mappingSchema,
  normalizeRow,
  type NormalizedContact,
} from "./normalize";

/** Row errors kept per import; beyond this only the count grows (bounded table size). */
export const MAX_STORED_ROW_ERRORS = 50_000;
const MAX_RECORD_BYTES = 64 * 1024;

interface PendingRow {
  rowNumber: number;
  record: Record<string, string>;
}

interface Counters {
  processedRows: number;
  imported: number;
  duplicates: number;
  invalid: number;
  suppressed: number;
}

export interface ProcessResult extends Counters {
  status: "COMPLETED" | "FAILED" | "CANCELLED" | "SKIPPED";
}

/**
 * Streams an uploaded CSV into contacts + list membership in batches. Memory stays flat:
 * no full-file read, and dedupe is done by the database (membership ON CONFLICT), not a Set.
 *
 * Counting rules (shown in the import report):
 * - imported:   rows that added a contact to the list
 * - duplicates: rows whose email was already in the list (earlier in this file or before)
 * - suppressed: rows whose email is on the global suppression list (not stored, not added)
 * - invalid:    rows rejected by validation (see import_row_error)
 * Re-importing the same file is therefore a no-op: everything counts as a duplicate.
 */
export async function processImport(
  db: PrismaClient,
  importJobId: string,
  { batchSize = 1_000, now = () => new Date() }: { batchSize?: number; now?: () => Date } = {},
): Promise<ProcessResult> {
  // Claim the job atomically: only a PENDING import can start (safe against double delivery).
  const claimed = await db.importJob.updateMany({
    where: { id: importJobId, status: "PENDING" },
    data: { status: "RUNNING", startedAt: now(), error: null },
  });
  const counters: Counters = {
    processedRows: 0,
    imported: 0,
    duplicates: 0,
    invalid: 0,
    suppressed: 0,
  };
  if (claimed.count === 0) return { status: "SKIPPED", ...counters };

  const job = await db.importJob.findUniqueOrThrow({ where: { id: importJobId } });
  const mapping = mappingSchema.parse(job.mapping);
  const options = importOptionsSchema.parse(job.options);
  const brands = new Set((await db.brand.findMany({ select: { slug: true } })).map((b) => b.slug));
  let storedErrors = 0;

  const parser = parse({
    columns: (header: string[]) => header.map((h) => h.trim()),
    bom: true,
    trim: true,
    skip_empty_lines: true,
    relax_column_count: true,
    relax_quotes: true, // tolerate stray quotes inside unquoted cells (common in exported sheets)
    max_record_size: MAX_RECORD_BYTES,
  });

  async function flush(batch: PendingRow[]): Promise<boolean> {
    const valid = new Map<string, NormalizedContact>();
    const errors: { rowNumber: number; email: string | null; reason: string }[] = [];
    let inBatchDuplicates = 0;

    for (const { rowNumber, record } of batch) {
      const result = normalizeRow(record, mapping, options, brands, now());
      if (!result.ok) errors.push({ rowNumber, email: result.email, reason: result.reason });
      else if (valid.has(result.contact.email)) inBatchDuplicates++;
      else valid.set(result.contact.email, result.contact);
    }

    const emails = [...valid.keys()];
    const suppressed = new Set(
      emails.length
        ? (
            await db.suppression.findMany({
              where: { email: { in: emails } },
              select: { email: true },
            })
          ).map((s) => s.email)
        : [],
    );
    const rows = [...valid.values()].filter((c) => !suppressed.has(c.email));

    let added = 0;
    if (rows.length) {
      added = await db.$transaction(async (tx) => {
        const contacts = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO contact (id, email, first_name, last_name, country, brand_slugs, source,
                               consent_source, consent_at, created_at, updated_at)
          SELECT gen_random_uuid(), r.email, r.first_name, r.last_name, r.country,
                 CASE WHEN r.brand IS NULL THEN '{}'::text[] ELSE ARRAY[r.brand] END,
                 r.source, r.consent_source, r.consent_at::timestamptz, now(), now()
          FROM unnest(
            ${rows.map((r) => r.email)}::text[],
            ${rows.map((r) => r.firstName)}::text[],
            ${rows.map((r) => r.lastName)}::text[],
            ${rows.map((r) => r.country)}::text[],
            ${rows.map((r) => r.brand)}::text[],
            ${rows.map((r) => r.source)}::text[],
            ${rows.map((r) => r.consentSource)}::text[],
            ${rows.map((r) => r.consentAt)}::text[]
          ) AS r(email, first_name, last_name, country, brand, source, consent_source, consent_at)
          ON CONFLICT (email) DO UPDATE SET
            first_name     = COALESCE(EXCLUDED.first_name, contact.first_name),
            last_name      = COALESCE(EXCLUDED.last_name, contact.last_name),
            country        = COALESCE(EXCLUDED.country, contact.country),
            brand_slugs    = ARRAY(SELECT DISTINCT b FROM unnest(contact.brand_slugs || EXCLUDED.brand_slugs) AS b),
            source         = COALESCE(contact.source, EXCLUDED.source),
            consent_source = COALESCE(EXCLUDED.consent_source, contact.consent_source),
            consent_at     = COALESCE(EXCLUDED.consent_at, contact.consent_at),
            updated_at     = now()
          RETURNING id`;
        const inserted = await tx.$queryRaw<{ contact_id: string }[]>`
          INSERT INTO list_membership (list_id, contact_id, import_job_id, added_at)
          SELECT ${job.listId}::uuid, c, ${job.id}::uuid, now()
          FROM unnest(${contacts.map((c) => c.id)}::uuid[]) AS c
          ON CONFLICT (list_id, contact_id) DO NOTHING
          RETURNING contact_id`;
        return inserted.length;
      });
    }

    const toStore = errors.slice(0, Math.max(0, MAX_STORED_ROW_ERRORS - storedErrors));
    if (toStore.length) {
      await db.importRowError.createMany({
        data: toStore.map((e) => ({ importJobId: job.id, ...e })),
      });
      storedErrors += toStore.length;
    }

    const delta: Counters = {
      processedRows: batch.length,
      imported: added,
      duplicates: inBatchDuplicates + (rows.length - added),
      invalid: errors.length,
      suppressed: suppressed.size,
    };
    for (const key of Object.keys(delta) as (keyof Counters)[]) counters[key] += delta[key];

    const updated = await db.importJob.update({
      where: { id: job.id },
      data: {
        processedRows: { increment: delta.processedRows },
        imported: { increment: delta.imported },
        duplicates: { increment: delta.duplicates },
        invalid: { increment: delta.invalid },
        suppressed: { increment: delta.suppressed },
        bytesProcessed: BigInt(parser.info.bytes),
      },
      select: { status: true },
    });
    return updated.status !== "CANCELLED";
  }

  let status: ProcessResult["status"] = "COMPLETED";
  try {
    const file = createReadStream(job.storagePath);
    // .pipe() does not forward errors: without this a missing file would hang the loop.
    file.on("error", (err) => parser.destroy(err));
    const input = file.pipe(parser);
    let batch: PendingRow[] = [];
    for await (const record of input as AsyncIterable<Record<string, string>>) {
      // +1 for the header line; parser.info.lines would also count multi-line quoted cells.
      batch.push({ rowNumber: counters.processedRows + batch.length + 2, record });
      if (batch.length >= batchSize) {
        const keepGoing = await flush(batch);
        batch = [];
        if (!keepGoing) {
          status = "CANCELLED";
          input.destroy();
          break;
        }
      }
    }
    if (status === "COMPLETED" && batch.length) await flush(batch);

    if (status === "COMPLETED") {
      await db.importJob.update({
        where: { id: job.id },
        data: { status: "COMPLETED", totalRows: counters.processedRows, finishedAt: now() },
      });
    } else {
      await db.importJob.update({ where: { id: job.id }, data: { finishedAt: now() } });
    }
  } catch (error) {
    status = "FAILED";
    const message =
      error instanceof CsvError
        ? `CSV error at line ${parser.info.lines}: ${error.message}`
        : "Import failed unexpectedly";
    logger.error("import failed", { importJobId, err: error });
    await db.importJob.update({
      where: { id: job.id },
      data: { status: "FAILED", error: message.slice(0, 500), finishedAt: now() },
    });
  } finally {
    // The upload holds personal data; nothing needs it once processing has ended.
    await deleteUpload(job.storagePath);
  }

  return { status, ...counters };
}
