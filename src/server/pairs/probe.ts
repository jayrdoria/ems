import type { PrismaClient } from "@prisma/client";
import type Redis from "ioredis";
import { Socket } from "node:net";
import { logger } from "@/lib/logger";
import { notify, type Alerter } from "@/server/alerts/alerts";
import { audit } from "@/server/audit";
import { liftPairSuspension, pausePair } from "@/server/events/health";
import type { MtaConfig } from "@/server/mta/client";
import { formatUtcDay } from "@/server/time";

/**
 * Pair health probe (ADR-0008, D8). Every minute the worker opens a TCP connection to each pair's
 * KumoProxy, sends a SOCKS5 greeting and (with KUMO_PROXY_USER/PASSWORD set) logs in like KumoMTA;
 * a wrong password on a server counts as a failure, so it is caught before any mail is sent.
 *  - 3 failures in a row → an ACTIVE pair is paused (kind UNREACHABLE): dispatch moves its new
 *    recipients to the healthy pairs, KumoMTA holds what is already queued for it.
 *  - healthy again for 10 minutes → an UNREACHABLE pause is lifted automatically, at most 3 times
 *    per UTC day; after that it stays paused for a human (a flapping server).
 * Pauses of any other kind (manual, reputation) are never lifted here.
 */
export const PROBE = {
  failuresToPause: 3,
  resumeAfterMs: 10 * 60_000,
  maxAutoResumesPerDay: 3,
  timeoutMs: 5_000,
} as const;

export interface ProbeOutcome {
  ok: boolean;
  detail?: string;
}

/** The SOCKS5 login KumoMTA uses (KUMO_PROXY_USER / KUMO_PROXY_PASSWORD). */
export interface ProxyAuth {
  user: string;
  password: string;
}

export const WRONG_PROXY_PASSWORD =
  "the proxy refused the login: KUMO_PROXY_PASSWORD on that server differs from the app server's";

/**
 * TCP connect + SOCKS5 greeting. With `auth`, also logs in (RFC 1929) exactly as KumoMTA will, so a
 * wrong password on a sending server shows here instead of only when mail is sent. The password is
 * only sent to the proxy, never logged.
 */
export function socks5Probe(
  host: string,
  port: number,
  timeoutMs: number = PROBE.timeoutMs,
  auth?: ProxyAuth,
): Promise<ProbeOutcome> {
  return new Promise((resolve) => {
    const socket = new Socket();
    let settled = false;
    let loginSent = false;
    const done = (outcome: ProbeOutcome) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(outcome);
    };
    socket.setTimeout(timeoutMs, () =>
      done({ ok: false, detail: `no answer within ${timeoutMs / 1000}s` }),
    );
    socket.once("error", (err: NodeJS.ErrnoException) =>
      done({ ok: false, detail: err.code ?? err.message }),
    );
    socket.on("data", (data: Buffer) => {
      if (loginSent) {
        // RFC 1929 reply: [version 1, status 0 = accepted]
        done(data[1] === 0x00 ? { ok: true } : { ok: false, detail: WRONG_PROXY_PASSWORD });
        return;
      }
      if (data[0] !== 0x05)
        return done({ ok: false, detail: "answered, but not as a SOCKS5 proxy" });
      if (!auth) return done({ ok: true });
      if (data[1] === 0x00) return done({ ok: true }); // proxy needs no login
      if (data[1] !== 0x02)
        return done({ ok: false, detail: "the proxy offers no password login" });
      const user = Buffer.from(auth.user);
      const password = Buffer.from(auth.password);
      loginSent = true;
      socket.write(
        Buffer.concat([
          Buffer.from([0x01, user.length]),
          user,
          Buffer.from([password.length]),
          password,
        ]),
      );
    });
    // Offer username/password only when we can log in; otherwise no-auth and username/password.
    const greeting = auth ? [0x05, 0x01, 0x02] : [0x05, 0x02, 0x00, 0x02];
    socket.connect(port, host, () => socket.write(Buffer.from(greeting)));
  });
}

/** The login from env, when both parts are set (production); otherwise greeting-only probes. */
export function proxyAuthFromEnv(e: {
  KUMO_PROXY_USER?: string;
  KUMO_PROXY_PASSWORD?: string;
}): ProxyAuth | undefined {
  return e.KUMO_PROXY_USER && e.KUMO_PROXY_PASSWORD
    ? { user: e.KUMO_PROXY_USER, password: e.KUMO_PROXY_PASSWORD }
    : undefined;
}

/** `{ip}:5000` → host/port for one pair. */
export function proxyTarget(template: string, pair: { ip: string; number: number }) {
  const address = template.replaceAll("{ip}", pair.ip).replaceAll("{number}", String(pair.number));
  const sep = address.lastIndexOf(":"); // the port follows the last colon (IPv6-safe)
  return { host: address.slice(0, sep), port: Number(address.slice(sep + 1)) };
}

export const probeKey = (pairId: string) => `ems:probe:${pairId}`;
const resumesKey = (pairId: string, day: string) => `ems:probe:resumes:${day}:${pairId}`;

export interface ProbeState {
  ok: boolean;
  failures: number;
  checkedAt: string | null;
  healthySince: string | null;
  detail: string | null;
}

export async function readProbeState(redis: Redis, pairId: string): Promise<ProbeState | null> {
  const raw = await redis.hgetall(probeKey(pairId));
  if (!raw.checkedAt) return null;
  return {
    ok: raw.ok === "1",
    failures: Number(raw.failures ?? 0),
    checkedAt: raw.checkedAt,
    healthySince: raw.healthySince || null,
    detail: raw.detail || null,
  };
}

export interface ProbeDeps {
  db: PrismaClient;
  redis: Redis;
  mta: MtaConfig | null;
  proxyAddress: string;
  /** SOCKS5 login to check on every proxy (production); without it the greeting only. */
  auth?: ProxyAuth;
  probe?: (host: string, port: number) => Promise<ProbeOutcome>;
  alert?: Alerter;
  now?: Date;
}

export interface PairProbeResult {
  number: number;
  ok: boolean;
  action: "none" | "paused" | "resumed" | "held";
  detail?: string;
}

/** One probe round over every pair that is not disabled. */
export async function runPairProbe(deps: ProbeDeps): Promise<PairProbeResult[]> {
  const now = deps.now ?? new Date();
  const probe =
    deps.probe ??
    ((host: string, port: number) => socks5Probe(host, port, PROBE.timeoutMs, deps.auth));
  const alert = deps.alert ?? notify;
  const pairs = await deps.db.sendingPair.findMany({
    where: { status: { not: "DISABLED" } },
    include: { ip: true },
    orderBy: { number: "asc" },
  });

  return Promise.all(
    pairs.map(async (pair): Promise<PairProbeResult> => {
      const { host, port } = proxyTarget(deps.proxyAddress, {
        ip: pair.ip.address,
        number: pair.number,
      });
      const outcome = await probe(host, port);
      const key = probeKey(pair.id);
      const prev = await readProbeState(deps.redis, pair.id);
      const failures = outcome.ok ? 0 : (prev?.failures ?? 0) + 1;
      const healthySince = outcome.ok
        ? prev?.ok && prev.healthySince
          ? prev.healthySince
          : now.toISOString()
        : "";
      await deps.redis
        .multi()
        .hset(key, {
          ok: outcome.ok ? "1" : "0",
          failures: String(failures),
          checkedAt: now.toISOString(),
          healthySince,
          detail: outcome.detail ?? "",
        })
        .expire(key, 86_400)
        .exec();

      const result: PairProbeResult = {
        number: pair.number,
        ok: outcome.ok,
        action: "none",
        detail: outcome.detail,
      };

      if (!outcome.ok && pair.status === "ACTIVE" && failures >= PROBE.failuresToPause) {
        const paused = await pausePair(
          { db: deps.db, mta: deps.mta, redis: deps.redis, alert },
          pair.id,
          `server unreachable (KumoProxy ${host}:${port}: ${outcome.detail ?? "no answer"})`,
          "UNREACHABLE",
        );
        if (paused) result.action = "paused";
        return result;
      }

      if (
        outcome.ok &&
        pair.status === "PAUSED" &&
        pair.pauseKind === "UNREACHABLE" &&
        now.getTime() - new Date(healthySince).getTime() >= PROBE.resumeAfterMs
      ) {
        const day = formatUtcDay(now);
        const resumes = await deps.redis.incr(resumesKey(pair.id, day));
        await deps.redis.expire(resumesKey(pair.id, day), 2 * 86_400);
        if (resumes > PROBE.maxAutoResumesPerDay) {
          result.action = "held";
          await alert({
            key: `pair-flapping:${pair.id}:${day}`,
            severity: "critical",
            subject: `Pair ${pair.number} (${pair.hostname}) keeps dropping out: left paused`,
            body: `Pair ${pair.number}'s server became unreachable more than ${PROBE.maxAutoResumesPerDay} times today. EMS stopped resuming it automatically.\nCheck the server, then resume it in Admin → Pairs.\nRunbook: docs/runbooks/proxy-unreachable.md`,
          });
          return result;
        }
        const updated = await deps.db.sendingPair.updateMany({
          where: { id: pair.id, status: "PAUSED", pauseKind: "UNREACHABLE" },
          data: { status: "ACTIVE", pausedReason: null, pausedAt: null, pauseKind: null },
        });
        if (!updated.count) return result;
        await liftPairSuspension(deps, pair.id);
        await audit(deps.db, {
          action: "pair.auto_resume",
          entityType: "sending_pair",
          entityId: pair.id,
          metadata: { number: pair.number, healthySince, resumesToday: resumes },
        });
        logger.info("sending pair resumed automatically", { pairId: pair.id, number: pair.number });
        await alert({
          key: `pair-resumed:${pair.id}:${now.toISOString().slice(0, 13)}`,
          severity: "info",
          subject: `Pair ${pair.number} (${pair.hostname}) is reachable again and resumed`,
          body: `Pair ${pair.number}'s server has answered for ${PROBE.resumeAfterMs / 60_000} minutes; EMS resumed it (automatic resume ${resumes} of ${PROBE.maxAutoResumesPerDay} today).`,
        });
        result.action = "resumed";
      }
      return result;
    }),
  );
}
