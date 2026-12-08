import { describe, expect, it } from "vitest";
import { logRecordBatchSchema, signWebhook, verifyWebhookSignature } from "./webhook";

const SECRET = "w".repeat(40);
const now = new Date("2026-12-08T12:00:00Z");
const ts = String(Math.floor(now.getTime() / 1000));
const body = '[{"type":"Delivery"}]';

describe("verifyWebhookSignature", () => {
  it("accepts a correct signature within the window", () => {
    const signature = signWebhook(SECRET, ts, body);
    expect(verifyWebhookSignature(SECRET, { timestamp: ts, signature }, body, now)).toBe("ok");
  });

  it("matches the Kumo policy's scheme: v1= + hex HMAC-SHA256(secret, `ts.body`)", () => {
    // Independent vector: printf '%s' '1796741073.[{"type":"Delivery"}]' | openssl dgst -sha256 -hmac key
    expect(signWebhook("key", "1796741073", body)).toBe(
      "v1=0ea9f2dd672773893fd0ffd82baf8ac7856e177f4a6aff972244d7ef9894b9fe",
    );
  });

  it.each([
    ["missing headers", { timestamp: null, signature: null }, "missing"],
    ["malformed signature", { timestamp: ts, signature: "sha256=abc" }, "malformed"],
    [
      "non-numeric timestamp",
      { timestamp: "yesterday", signature: `v1=${"0".repeat(64)}` },
      "malformed",
    ],
    ["wrong signature", { timestamp: ts, signature: `v1=${"0".repeat(64)}` }, "mismatch"],
  ] as const)("rejects %s", (_label, headers, expected) => {
    expect(verifyWebhookSignature(SECRET, headers, body, now)).toBe(expected);
  });

  it("rejects a replayed (stale) or future-dated request", () => {
    const old = String(Number(ts) - 301);
    const future = String(Number(ts) + 301);
    expect(
      verifyWebhookSignature(
        SECRET,
        { timestamp: old, signature: signWebhook(SECRET, old, body) },
        body,
        now,
      ),
    ).toBe("stale");
    expect(
      verifyWebhookSignature(
        SECRET,
        { timestamp: future, signature: signWebhook(SECRET, future, body) },
        body,
        now,
      ),
    ).toBe("stale");
  });

  it("detects a body changed after signing", () => {
    const signature = signWebhook(SECRET, ts, body);
    expect(verifyWebhookSignature(SECRET, { timestamp: ts, signature }, `${body} `, now)).toBe(
      "mismatch",
    );
  });
});

describe("logRecordBatchSchema", () => {
  it("accepts records with a type and keeps unknown fields", () => {
    const parsed = logRecordBatchSchema.parse([{ type: "Bounce", recipient: "a@b.test" }]);
    expect(parsed[0]).toEqual({ type: "Bounce", recipient: "a@b.test" });
  });

  it.each([[[]], [{}], [[{ recipient: "x" }]], ["nope"]])("rejects %j", (input) => {
    expect(logRecordBatchSchema.safeParse(input).success).toBe(false);
  });
});
