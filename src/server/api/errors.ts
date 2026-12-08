import type { ZodError } from "zod";

/** Every API error response has this shape. */
export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

export class ApiError extends Error {
  override name = "ApiError";
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new ApiError(400, "BAD_REQUEST", message, details);
export const unauthenticated = () => new ApiError(401, "UNAUTHENTICATED", "Sign in required");
export const forbidden = (message = "You do not have access to this resource") =>
  new ApiError(403, "FORBIDDEN", message);
export const notFound = (what = "Resource") => new ApiError(404, "NOT_FOUND", `${what} not found`);
export const conflict = (message: string) => new ApiError(409, "CONFLICT", message);
export const payloadTooLarge = (maxBytes: number) =>
  new ApiError(413, "PAYLOAD_TOO_LARGE", `Request body exceeds ${maxBytes} bytes`);
export const unsupportedMediaType = () =>
  new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json");
export const tooManyRequests = () =>
  new ApiError(429, "RATE_LIMITED", "Too many requests, try again later");

/** Zod issues → `{ fieldErrors, formErrors }`, safe to return to clients (no input values). */
export function validationError(where: "body" | "query" | "params", error: ZodError): ApiError {
  const flat = error.flatten();
  return new ApiError(400, "VALIDATION_FAILED", `Invalid request ${where}`, {
    fieldErrors: flat.fieldErrors,
    formErrors: flat.formErrors,
  });
}
