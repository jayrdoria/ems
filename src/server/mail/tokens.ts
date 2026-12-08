import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Signed, expiring tokens for open pixels, click redirects and unsubscribe links.
 * Compact binary payload (no guessable ids, short URLs):
 *
 *   version(1) kind(1) messageId(16) linkPosition(2) expiresAt(4, unix s) = 24 bytes
 *   token = base64url(payload) + "." + base64url(HMAC-SHA256(payload)[0..16])
 */
export type TokenKind = "open" | "click" | "unsubscribe";

const VERSION = 1;
const KIND_CODE: Record<TokenKind, number> = { open: 1, click: 2, unsubscribe: 3 };
const CODE_KIND = new Map(Object.entries(KIND_CODE).map(([k, v]) => [v, k as TokenKind]));
const PAYLOAD_BYTES = 24;
const SIG_BYTES = 16;
const DAY_S = 86_400;

/** Unsubscribe links must keep working long after the send; tracking links matter less. */
export const TOKEN_TTL_DAYS: Record<TokenKind, number> = {
  open: 180,
  click: 180,
  unsubscribe: 730,
};

export interface TokenPayload {
  kind: TokenKind;
  messageId: string;
  /** Click tokens: position of the link in the campaign (CampaignLink.position). 0 otherwise. */
  position: number;
  expiresAt: Date;
}

export type VerifyResult =
  | { ok: true; payload: TokenPayload; expired: boolean }
  | { ok: false; reason: "malformed" | "signature" };

function uuidToBytes(uuid: string): Buffer {
  const hex = uuid.replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/i.test(hex)) throw new Error("messageId must be a UUID");
  return Buffer.from(hex, "hex");
}

function bytesToUuid(bytes: Buffer): string {
  const h = bytes.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const sign = (payload: Buffer, secret: string) =>
  createHmac("sha256", secret).update(payload).digest().subarray(0, SIG_BYTES);

export function signToken(
  input: { kind: TokenKind; messageId: string; position?: number; now?: Date },
  secret: string,
): string {
  const position = input.position ?? 0;
  if (!Number.isInteger(position) || position < 0 || position > 0xffff) {
    throw new Error("position out of range");
  }
  const now = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const payload = Buffer.alloc(PAYLOAD_BYTES);
  payload.writeUInt8(VERSION, 0);
  payload.writeUInt8(KIND_CODE[input.kind], 1);
  uuidToBytes(input.messageId).copy(payload, 2);
  payload.writeUInt16BE(position, 18);
  payload.writeUInt32BE(now + TOKEN_TTL_DAYS[input.kind] * DAY_S, 20);
  return `${payload.toString("base64url")}.${sign(payload, secret).toString("base64url")}`;
}

/**
 * Verifies against the current secret and any previous ones (rotation). A token with a valid
 * signature but past its expiry returns ok with `expired: true`, so callers can still e.g.
 * redirect a click without recording it.
 */
export function verifyToken(
  token: string,
  secrets: readonly string[],
  { expectedKind, now = new Date() }: { expectedKind?: TokenKind; now?: Date } = {},
): VerifyResult {
  const [p, s, extra] = token.split(".");
  if (!p || !s || extra !== undefined || p.length > 64 || s.length > 32) {
    return { ok: false, reason: "malformed" };
  }
  const payload = Buffer.from(p, "base64url");
  const signature = Buffer.from(s, "base64url");
  if (payload.length !== PAYLOAD_BYTES || signature.length !== SIG_BYTES) {
    return { ok: false, reason: "malformed" };
  }
  const valid = secrets.some((secret) => timingSafeEqual(sign(payload, secret), signature));
  if (!valid) return { ok: false, reason: "signature" };

  const kind = CODE_KIND.get(payload.readUInt8(1));
  if (payload.readUInt8(0) !== VERSION || !kind || (expectedKind && kind !== expectedKind)) {
    return { ok: false, reason: "malformed" };
  }
  const expiresAt = new Date(payload.readUInt32BE(20) * 1000);
  return {
    ok: true,
    payload: {
      kind,
      messageId: bytesToUuid(payload.subarray(2, 18)),
      position: payload.readUInt16BE(18),
      expiresAt,
    },
    expired: expiresAt.getTime() < now.getTime(),
  };
}

/** Current secret first, then the optional previous one. */
export function tokenSecrets(e: {
  TOKEN_SIGNING_SECRET: string;
  TOKEN_SIGNING_SECRET_PREVIOUS?: string;
}): string[] {
  return e.TOKEN_SIGNING_SECRET_PREVIOUS
    ? [e.TOKEN_SIGNING_SECRET, e.TOKEN_SIGNING_SECRET_PREVIOUS]
    : [e.TOKEN_SIGNING_SECRET];
}
