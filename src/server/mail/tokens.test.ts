import { describe, expect, it } from "vitest";
import { signToken, TOKEN_TTL_DAYS, tokenSecrets, verifyToken } from "./tokens";

const SECRET = "s".repeat(40);
const OLD = "o".repeat(40);
const messageId = "01a255f8-5ccb-7781-910f-4e5799f5c5fe";
const now = new Date("2026-12-08T00:00:00Z");

describe("signed tokens", () => {
  it("round-trips kind, message id and link position", () => {
    const token = signToken({ kind: "click", messageId, position: 7, now }, SECRET);
    expect(token).toMatch(/^[\w-]{32}\.[\w-]{22}$/); // short, URL-safe
    const result = verifyToken(token, [SECRET], { now });
    expect(result).toMatchObject({
      ok: true,
      expired: false,
      payload: { kind: "click", messageId, position: 7 },
    });
  });

  it("rejects any tampering with the payload or signature", () => {
    const token = signToken({ kind: "open", messageId, now }, SECRET);
    const [payload = "", sig = ""] = token.split(".");
    const flip = (s: string, i: number) =>
      s.slice(0, i) + (s[i] === "A" ? "B" : "A") + s.slice(i + 1);
    expect(verifyToken(`${flip(payload, 5)}.${sig}`, [SECRET])).toEqual({
      ok: false,
      reason: "signature",
    });
    expect(verifyToken(`${payload}.${flip(sig, 3)}`, [SECRET])).toEqual({
      ok: false,
      reason: "signature",
    });
  });

  it("rejects a token signed with another secret, accepts the previous secret", () => {
    const token = signToken({ kind: "unsubscribe", messageId, now }, OLD);
    expect(verifyToken(token, [SECRET]).ok).toBe(false);
    expect(
      verifyToken(
        token,
        tokenSecrets({ TOKEN_SIGNING_SECRET: SECRET, TOKEN_SIGNING_SECRET_PREVIOUS: OLD }),
      ).ok,
    ).toBe(true);
  });

  it("flags expiry but keeps the payload (clicks can still redirect)", () => {
    const token = signToken({ kind: "click", messageId, now }, SECRET);
    const later = new Date(now.getTime() + (TOKEN_TTL_DAYS.click + 1) * 86_400_000);
    expect(verifyToken(token, [SECRET], { now: later })).toMatchObject({ ok: true, expired: true });
  });

  it("enforces the expected kind (an open token cannot unsubscribe)", () => {
    const token = signToken({ kind: "open", messageId, now }, SECRET);
    expect(verifyToken(token, [SECRET], { expectedKind: "unsubscribe" }).ok).toBe(false);
  });

  it.each(["", "abc", "a.b.c", "x".repeat(200), "AAAA.BBBB"])("rejects malformed %j", (t) => {
    expect(verifyToken(t, [SECRET])).toEqual({ ok: false, reason: "malformed" });
  });

  it("unsubscribe tokens live much longer than tracking tokens", () => {
    expect(TOKEN_TTL_DAYS.unsubscribe).toBeGreaterThanOrEqual(365 * 2);
  });
});
