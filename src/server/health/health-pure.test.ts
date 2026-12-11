import { createServer, type Server } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { alertSender, createEmailAlerter, type Alert } from "@/server/alerts/alerts";
import {
  proxyAuthFromEnv,
  proxyTarget,
  socks5Probe,
  WRONG_PROXY_PASSWORD,
} from "@/server/pairs/probe";
import { checkBlocklists } from "./blocklist";
import { watchdogAlerts, WATCHDOG } from "./watchdog";

const alert: Alert = { key: "k", severity: "warning", subject: "Subject", body: "Body" };

describe("email alerter", () => {
  it("sends once per dedupe window and prefixes the severity", async () => {
    const seen = new Set<string>();
    const redis = {
      set: vi.fn(async (key: string) => {
        if (seen.has(key)) return null;
        seen.add(key);
        return "OK";
      }),
    };
    const send = vi.fn(async () => undefined);
    const alerter = createEmailAlerter({
      redis: redis as never,
      send,
      from: "ems@x.test",
      to: ["ops@x.test"],
    });
    await alerter(alert);
    await alerter(alert);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]).toEqual([
      expect.objectContaining({
        subject: "[EMS warning] Subject",
        to: ["ops@x.test"],
        from: "ems@x.test",
      }),
    ]);
  });

  it("still sends when Redis is down and never throws when SMTP fails", async () => {
    const send = vi.fn(async () => {
      throw new Error("smtp down");
    });
    const alerter = createEmailAlerter({
      redis: { set: async () => Promise.reject(new Error("redis down")) } as never,
      send,
      from: "a@x.test",
      to: ["b@x.test"],
    });
    await expect(alerter(alert)).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("uses the display name when ALERT_EMAIL_FROM_NAME is set", () => {
    const to = ["ops@x.test"];
    expect(alertSender({ ALERT_EMAIL_FROM: "ems@x.test", ALERT_EMAIL_TO: to })).toBe("ems@x.test");
    expect(
      alertSender({
        ALERT_EMAIL_FROM: "ems@x.test",
        ALERT_EMAIL_FROM_NAME: "EMS Alerts",
        ALERT_EMAIL_TO: to,
      }),
    ).toEqual({ name: "EMS Alerts", address: "ems@x.test" });
    expect(alertSender({ ALERT_EMAIL_FROM_NAME: "EMS Alerts", ALERT_EMAIL_TO: to })).toEqual({
      name: "EMS Alerts",
      address: "ops@x.test",
    });
  });
});

describe("watchdog", () => {
  const now = 1_000_000_000;
  it("alerts when injected mail has had no report for 15 minutes", () => {
    expect(
      watchdogAlerts({ now, firstUnreported: now - WATCHDOG.silenceMs - 1, injectBacklog: 0 }).map(
        (a) => a.key,
      ),
    ).toEqual(["mta-reports-silent"]);
    expect(watchdogAlerts({ now, firstUnreported: now - 60_000, injectBacklog: 0 })).toEqual([]);
    expect(watchdogAlerts({ now, firstUnreported: null, injectBacklog: 0 })).toEqual([]);
  });

  it("alerts on a large inject backlog", () => {
    expect(
      watchdogAlerts({
        now,
        firstUnreported: null,
        injectBacklog: WATCHDOG.maxInjectBacklog + 1,
      })[0]?.key,
    ).toBe("inject-backlog");
  });
});

describe("blocklists", () => {
  it("reports listings, ignores not-listed and treats refusals as unknown", async () => {
    const lookup = async (name: string) => {
      if (name === "30.113.0.203.zen.spamhaus.org") return ["127.0.0.3"];
      if (name === "30.113.0.203.bl.spamcop.net")
        throw Object.assign(new Error("nx"), { code: "ENOTFOUND" });
      if (name === "30.113.0.203.b.barracudacentral.org")
        throw Object.assign(new Error("t"), { code: "ETIMEOUT" });
      if (name === "one.test.dbl.spamhaus.org") return ["127.255.255.254"]; // public-resolver refusal
      return [];
    };
    const r = await checkBlocklists({ ip: "203.0.113.30", domain: "one.test" }, lookup);
    expect(r.listings).toEqual(["zen.spamhaus.org (127.0.0.3)"]);
    expect(r.unknown).toEqual([
      "b.barracudacentral.org (ETIMEOUT)",
      "dbl.spamhaus.org (127.255.255.254)",
    ]);
  });

  it("is clean when nothing answers", async () => {
    const r = await checkBlocklists({ ip: "203.0.113.30", domain: "one.test" }, async () => {
      throw Object.assign(new Error("nx"), { code: "ENOTFOUND" });
    });
    expect(r).toMatchObject({ listings: [], unknown: [] });
  });
});

describe("KumoProxy probe", () => {
  let socks: Server;
  let silent: Server;
  let socksPort = 0;
  let silentPort = 0;
  beforeAll(async () => {
    socks = createServer((c) => c.once("data", () => c.write(Buffer.from([0x05, 0x02]))));
    silent = createServer(() => undefined);
    await new Promise<void>((r) => socks.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => silent.listen(0, "127.0.0.1", r));
    socksPort = (socks.address() as { port: number }).port;
    silentPort = (silent.address() as { port: number }).port;
  });
  afterAll(() => {
    socks.close();
    silent.close();
  });

  it("is ok when a SOCKS5 server answers the greeting", async () => {
    expect(await socks5Probe("127.0.0.1", socksPort)).toEqual({ ok: true });
  });

  it("fails on a refused port and on silence", async () => {
    const refused = await socks5Probe("127.0.0.1", 1);
    expect(refused.ok).toBe(false);
    const timeout = await socks5Probe("127.0.0.1", silentPort, 200);
    expect(timeout).toEqual({ ok: false, detail: "no answer within 0.2s" });
  });

  it("logs in like KumoMTA when a login is given, and reports a wrong password", async () => {
    // RFC 1929 fake: answers the greeting with "username/password", then checks the login.
    const good = "right-password-0123456789";
    const login = createServer((c) => {
      let greeted = false;
      c.on("data", (d) => {
        if (!greeted) {
          greeted = true;
          c.write(Buffer.from([0x05, d.includes(0x02) ? 0x02 : 0xff]));
          return;
        }
        const ulen = d[1] ?? 0;
        const user = d.subarray(2, 2 + ulen).toString();
        const plen = d[2 + ulen] ?? 0;
        const password = d.subarray(3 + ulen, 3 + ulen + plen).toString();
        c.write(Buffer.from([0x01, user === "ems" && password === good ? 0x00 : 0x01]));
      });
    });
    await new Promise<void>((r) => login.listen(0, "127.0.0.1", r));
    const port = (login.address() as { port: number }).port;
    try {
      expect(await socks5Probe("127.0.0.1", port, 2000, { user: "ems", password: good })).toEqual({
        ok: true,
      });
      expect(
        await socks5Probe("127.0.0.1", port, 2000, { user: "ems", password: "wrong-password-xyz" }),
      ).toEqual({ ok: false, detail: WRONG_PROXY_PASSWORD });
      // Without a login only the greeting is checked (local stacks).
      expect(await socks5Probe("127.0.0.1", port, 2000)).toEqual({ ok: true });
    } finally {
      login.close();
    }
  });

  it("treats a proxy that needs no login as up, and one without password login as down", async () => {
    const auth = { user: "ems", password: "x".repeat(20) };
    const noPw = createServer((c) => c.once("data", () => c.write(Buffer.from([0x05, 0xff]))));
    const open = createServer((c) => c.once("data", () => c.write(Buffer.from([0x05, 0x00]))));
    await new Promise<void>((r) => noPw.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => open.listen(0, "127.0.0.1", r));
    try {
      const noPwPort = (noPw.address() as { port: number }).port;
      const openPort = (open.address() as { port: number }).port;
      expect(await socks5Probe("127.0.0.1", noPwPort, 2000, auth)).toEqual({
        ok: false,
        detail: "the proxy offers no password login",
      });
      expect(await socks5Probe("127.0.0.1", openPort, 2000, auth)).toEqual({ ok: true });
    } finally {
      noPw.close();
      open.close();
    }
  });

  it("builds the login only when user and password are both set", () => {
    expect(
      proxyAuthFromEnv({ KUMO_PROXY_USER: "ems", KUMO_PROXY_PASSWORD: "p".repeat(20) }),
    ).toEqual({ user: "ems", password: "p".repeat(20) });
    expect(proxyAuthFromEnv({ KUMO_PROXY_USER: "ems" })).toBeUndefined();
    expect(proxyAuthFromEnv({})).toBeUndefined();
  });

  it("fills the address template per pair", () => {
    expect(proxyTarget("{ip}:5000", { ip: "203.0.113.30", number: 1 })).toEqual({
      host: "203.0.113.30",
      port: 5000,
    });
    expect(proxyTarget("kumo-proxy-{number}:5000", { ip: "x", number: 2 })).toEqual({
      host: "kumo-proxy-2",
      port: 5000,
    });
  });
});
