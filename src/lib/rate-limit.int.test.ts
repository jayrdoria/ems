import Redis from "ioredis";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { rateLimit } from "./rate-limit";

const client = new Redis(process.env.REDIS_URL ?? ""); // the test Redis DB (int-env.ts)
const prefix = `ems:test:${randomUUID()}`;

afterAll(async () => {
  const keys = await client.keys(`${prefix}:*`);
  if (keys.length) await client.del(...keys);
  client.disconnect();
});

describe("rateLimit (sliding window, real Redis)", () => {
  const rule = { name: "t", limit: 3, windowMs: 10_000 };

  it("allows up to the limit, then denies", async () => {
    const now = 1_000_000;
    const results = [];
    for (let i = 0; i < 4; i++)
      results.push(await rateLimit(client, rule, "a", { prefix, now: now + i }));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results[2]?.remaining).toBe(0);
    expect(results[3]?.resetAt).toBe(now + 10_000);
  });

  it("slides: hits leave the window one by one", async () => {
    const now = 2_000_000;
    for (let i = 0; i < 3; i++) await rateLimit(client, rule, "b", { prefix, now: now + i * 1000 });
    expect((await rateLimit(client, rule, "b", { prefix, now: now + 9_999 })).allowed).toBe(false);
    // The first hit (t=now) is outside the window at now+10_000; one slot frees up.
    expect((await rateLimit(client, rule, "b", { prefix, now: now + 10_000 })).allowed).toBe(true);
    expect((await rateLimit(client, rule, "b", { prefix, now: now + 10_001 })).allowed).toBe(false);
  });

  it("keeps identifiers independent", async () => {
    const now = 3_000_000;
    for (let i = 0; i < 3; i++) await rateLimit(client, rule, "c1", { prefix, now });
    expect((await rateLimit(client, rule, "c2", { prefix, now })).allowed).toBe(true);
  });

  it("fails open or closed as configured when Redis is unreachable", async () => {
    const broken = new Redis("redis://127.0.0.1:1", {
      lazyConnect: true,
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
    });
    broken.on("error", () => undefined);
    expect((await rateLimit(broken, { ...rule, onError: "allow" }, "d", { prefix })).allowed).toBe(
      true,
    );
    expect((await rateLimit(broken, { ...rule, onError: "deny" }, "d", { prefix })).allowed).toBe(
      false,
    );
    broken.disconnect();
  });
});

describe("isRateLimited (peek, real Redis)", () => {
  it("reports the limit without consuming a slot", async () => {
    const { isRateLimited } = await import("./rate-limit");
    const rule = { name: "peek", limit: 2, windowMs: 10_000 };
    const now = 5_000_000;
    expect(await isRateLimited(client, rule, "p", { prefix, now })).toBe(false);
    expect(await isRateLimited(client, rule, "p", { prefix, now })).toBe(false); // peeking is free
    await rateLimit(client, rule, "p", { prefix, now });
    await rateLimit(client, rule, "p", { prefix, now: now + 1 });
    expect(await isRateLimited(client, rule, "p", { prefix, now: now + 2 })).toBe(true);
    expect(await isRateLimited(client, rule, "p", { prefix, now: now + 10_001 })).toBe(false);
  });
});
