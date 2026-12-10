import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildKumoConfig,
  diffKumoConfig,
  writeKumoConfig,
  type KumoPairInput,
  type KumoPairsFile,
} from "./kumo-config";

const pairs: KumoPairInput[] = [
  {
    number: 2,
    ip: "82.192.91.31",
    hostname: "mail2.spresso.fit",
    domain: "spresso.fit",
    dkimSelector: "ems1",
    hasDkimKey: false,
  },
  {
    number: 1,
    ip: "82.192.91.30",
    hostname: "mail1.fortuner.world",
    domain: "fortuner.world",
    dkimSelector: "ems1",
    hasDkimKey: true,
  },
];
const opts = {
  proxyAddress: "{ip}:5000",
  proxySourceAddress: "{ip}",
  kumoDkimPath: "/var/lib/kumo-dkim",
};

describe("buildKumoConfig", () => {
  const files = buildKumoConfig(pairs, opts);

  it("routes every pair through its own server's KumoProxy, binding that server's IP", () => {
    const parsed = JSON.parse(files["pairs.json"]) as KumoPairsFile;
    expect(parsed.pairs).toEqual([
      {
        tenant: "pair-1",
        ehlo_domain: "mail1.fortuner.world",
        proxy_server: "82.192.91.30:5000",
        source_address: "82.192.91.30",
        domain: "fortuner.world",
        dkim: true,
      },
      {
        tenant: "pair-2",
        ehlo_domain: "mail2.spresso.fit",
        proxy_server: "82.192.91.31:5000",
        source_address: "82.192.91.31",
        domain: "spresso.fit",
        dkim: false,
      },
    ]);
  });

  it("signs only domains with a key file and never contains a secret", () => {
    expect(files["dkim_data.toml"]).toContain('[domain."fortuner.world"]');
    expect(files["dkim_data.toml"]).toContain('filename = "/var/lib/kumo-dkim/fortuner.world.key"');
    expect(files["dkim_data.toml"]).not.toContain("spresso.fit");
    for (const content of Object.values(files))
      expect(content).not.toMatch(/password|BEGIN .*PRIVATE KEY/i);
  });

  it("accepts bounces and complaint reports for every pair's bounce domain, never relaying them", () => {
    expect(files["listener_domains.toml"]).toContain('["bounce.fortuner.world"]');
    expect(files["listener_domains.toml"]).toContain('["bounce.spresso.fit"]');
    expect(
      files["listener_domains.toml"].match(/^log_(?:oob|arf) = "LogThenDrop"$/gm),
    ).toHaveLength(4);
    expect(files["listener_domains.toml"]).not.toMatch(/=\s*true/);
  });

  it("supports the local proxy containers", () => {
    const local = buildKumoConfig(pairs, {
      ...opts,
      proxyAddress: "kumo-proxy-{number}:5000",
      proxySourceAddress: "0.0.0.0",
    });
    const parsed = JSON.parse(local["pairs.json"]) as KumoPairsFile;
    expect(parsed.pairs[0]).toMatchObject({
      proxy_server: "kumo-proxy-1:5000",
      source_address: "0.0.0.0",
    });
  });

  it("writes atomically and reports what changed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ems-kumo-"));
    try {
      expect((await diffKumoConfig(dir, files)).map((d) => d.status)).toEqual([
        "new",
        "new",
        "new",
      ]);
      await writeKumoConfig(dir, files);
      expect(await readFile(join(dir, "pairs.json"), "utf8")).toBe(files["pairs.json"]);
      expect((await diffKumoConfig(dir, files)).map((d) => d.status)).toEqual([
        "unchanged",
        "unchanged",
        "unchanged",
      ]);
      const changed = buildKumoConfig(pairs.slice(1), opts);
      expect((await diffKumoConfig(dir, changed)).map((d) => d.status)).toEqual([
        "changed",
        "unchanged",
        "changed",
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
