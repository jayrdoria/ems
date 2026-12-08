import { badRequest, payloadTooLarge, unsupportedMediaType } from "./errors";

export const DEFAULT_MAX_BODY_BYTES = 1_000_000;

/**
 * Client IP. In production Nginx sets X-Real-IP (and overwrites any client-sent value);
 * X-Forwarded-For's first hop is the fallback for local/dev proxies.
 */
export function clientIp(headers: Headers): string {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || "unknown";
}

/** Reads the body as text while enforcing a byte cap during the read (not after). */
export async function readRawBody(
  req: Request,
  maxBytes = DEFAULT_MAX_BODY_BYTES,
): Promise<string> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw payloadTooLarge(maxBytes);
  if (!req.body) return "";

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw payloadTooLarge(maxBytes);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export function parseJsonText(text: string): unknown {
  if (!text.trim()) throw badRequest("Request body is required");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw badRequest("Request body is not valid JSON");
  }
}

/** Reads and parses a JSON body (content type checked, size capped while reading). */
export async function readJsonBody(
  req: Request,
  maxBytes = DEFAULT_MAX_BODY_BYTES,
): Promise<unknown> {
  const contentType = req.headers.get("content-type") ?? "";
  if (!/^application\/(?:[\w.+-]+\+)?json\b/i.test(contentType)) throw unsupportedMediaType();
  return parseJsonText(await readRawBody(req, maxBytes));
}

/** Query string → plain object (last value wins for repeated keys). */
export function queryObject(url: string): Record<string, string> {
  return Object.fromEntries(new URL(url).searchParams.entries());
}
