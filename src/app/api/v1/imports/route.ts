import { z } from "zod";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { RATE_LIMITS } from "@/lib/rate-limit";
import { apiRoute, created } from "@/server/api/handler";
import { createUpload, listImports, uploadQuerySchema } from "@/server/import/service";

export const GET = apiRoute(
  { access: "user", query: z.object({ listId: z.string().uuid().optional() }) },
  async (ctx) => ({ imports: await listImports(prisma, ctx.query.listId) }),
);

/**
 * Step 1 of an import: the raw CSV is the request body (streamed to disk, size-capped);
 * `listId` and `fileName` are query parameters. Returns the header, a sample and a
 * suggested column mapping. Step 2 is POST /imports/{id}/start.
 */
export const POST = apiRoute(
  { access: "user", query: uploadQuerySchema, rateLimit: RATE_LIMITS.upload },
  async (ctx) => {
    const config = env();
    return created(
      await createUpload(
        prisma,
        { uploadDir: config.UPLOAD_DIR, maxBytes: config.IMPORT_MAX_BYTES },
        { user: ctx.user, ip: ctx.ip },
        {
          listId: ctx.query.listId,
          fileName: ctx.query.fileName,
          contentType: ctx.req.headers.get("content-type"),
          contentLength: ctx.req.headers.get("content-length"),
          body: ctx.req.body,
        },
      ),
    );
  },
);
