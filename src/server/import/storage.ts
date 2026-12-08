import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { payloadTooLarge } from "@/server/api/errors";

/** Server-chosen path; the client never influences it beyond the (validated) job id. */
export function uploadPath(uploadDir: string, importJobId: string): string {
  if (!/^[0-9a-f-]{36}$/.test(importJobId)) throw new Error("Invalid import job id");
  return path.join(uploadDir, `${importJobId}.csv`);
}

/**
 * Streams a request body to disk, aborting (and deleting the partial file) once it
 * exceeds `maxBytes`. Memory stays flat regardless of file size. Returns bytes written.
 */
export async function saveUpload(
  body: ReadableStream<Uint8Array>,
  destination: string,
  maxBytes: number,
): Promise<number> {
  await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
  let size = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.byteLength;
      callback(size > maxBytes ? payloadTooLarge(maxBytes) : null, chunk);
    },
  });
  try {
    await pipeline(
      Readable.fromWeb(body as WebReadableStream<Uint8Array>),
      limiter,
      createWriteStream(destination, { mode: 0o600 }),
    );
  } catch (error) {
    await rm(destination, { force: true });
    throw error;
  }
  return size;
}

export async function deleteUpload(destination: string): Promise<void> {
  await rm(destination, { force: true });
}
