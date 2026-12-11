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
    ip: "203.0.113.31",
    hostname: "mail2.pair2.example.test",
    domain: "pair2.example.test",
    dkimSelector: "ems1",
    hasDkimKey: false,
  },
  {
    number: 1,
    ip: "203.0.113.30",
    hostname: "mail1.pair1.example.test",
    domain: "pair1.example.test",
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
        ehlo_domain: "mail1.pair1.example.test",
        proxy_server: "203.0.113.30:5000",
        source_address: "203.0.113.30",
        domain: "pair1.example.test",
        dkim: true,
      },
      {
        tenant: "pair-2",
        ehlo_domain: "mail2.pair2.example.test",
        proxy_server: "203.0.113.31:5000",
        source_address: "203.0.113.31",
        domain: "pair2.example.test",
        dkim: false,
      },
    ]);
  });

  it("signs only domains with a key file and never contains a secret", () => {
    expect(files["dkim_data.toml"]).toContain('[domain."pair1.example.test"]');
    expect(files["dkim_data.toml"]).toContain(
      'filename = "/var/lib/kumo-dkim/pair1.example.test.key"',
    );
    expect(files["dkim_data.toml"]).not.toContain("pair2.example.test");
    for (const content of Object.values(files))
      expect(content).not.toMatch(/password|BEGIN .*PRIVATE KEY/i);
  });

  it("accepts bounces and complaint reports for every pair's bounce domain, never relaying them", () => {
    expect(files["listener_domains.toml"]).toContain('["bounce.pair1.example.test"]');
    expect(files["listener_domains.toml"]).toContain('["bounce.pair2.example.test"]');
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
