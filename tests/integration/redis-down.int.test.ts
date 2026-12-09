import Redis from "ioredis";
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { RATE_LIMITS, rateLimit } from "@/lib/rate-limit";
import { runDispatchTick } from "@/server/dispatch/dispatcher";
import { isKillSwitchActive, shouldStop } from "@/server/dispatch/stop-flags";

/**
 * Failure case (phase 14): Redis is unreachable. Sending must stop (never "send anyway"),
 * login must refuse (fail closed), the general API limiter must not lock everyone out.
 */
const dead = new Redis("redis://127.0.0.1:1", {
  lazyConnect: true,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 0,
  retryStrategy: () => null,
});
afterAll(() => dead.disconnect());

describe("Redis down", () => {
  it("injectors treat unreadable stop flags as a stop", async () => {
    expect(await shouldStop(dead, "00000000-0000-7000-8000-000000000001")).toBe(
      "stop flags unavailable",
    );
  });

  it("the kill switch check halts sending", async () => {
    expect(await isKillSwitchActive(prisma, dead)).toBe(true);
  });

  it("the dispatcher plans and dispatches nothing", async () => {
    const enqueued: unknown[] = [];
    const result = await runDispatchTick({
      db: prisma,
      redis: dead,
      enqueueInject: async (jobs) => void enqueued.push(...jobs),
      globalDailyCap: 1_000_000,
    });
    expect(result.halted).toBe(true);
    expect(enqueued).toHaveLength(0);
  });

  it("login rate limits fail closed; the general API limit fails open", async () => {
    expect((await rateLimit(dead, RATE_LIMITS.loginIp, "ip:203.0.113.1")).allowed).toBe(false);
    expect((await rateLimit(dead, RATE_LIMITS.loginEmail, "e:a@example.com")).allowed).toBe(false);
    expect((await rateLimit(dead, RATE_LIMITS.api, "u:x")).allowed).toBe(true);
  });
});
