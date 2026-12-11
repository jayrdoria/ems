import { describe, expect, it } from "vitest";
import { generateDkimKey, publicKeyFromPrivate } from "@/server/dkim/keys";
import { isPublicIpv4, pairFileSchema } from "./register";

describe("isPublicIpv4", () => {
  it.each([
    ["1.1.1.1", true],
    ["8.8.8.8", true],
    ["10.0.0.1", false],
    ["172.16.5.4", false],
    ["192.168.1.1", false],
    ["127.0.0.1", false],
    ["192.0.2.30", false],
    ["198.51.100.1", false],
    ["203.0.113.9", false],
    ["100.64.0.1", false],
    ["224.0.0.1", false],
    ["2001:db8::1", false],
    ["not-an-ip", false],
  ])("%s → %s", (ip, expected) => {
    expect(isPublicIpv4(ip)).toBe(expected);
  });
});

describe("pairFileSchema", () => {
  it("lowercases domains and accepts an optional brand", () => {
    const parsed = pairFileSchema.parse({
      pairs: [{ number: 1, ip: "203.0.113.30", domain: "Pair1.Example.Test", brand: "Brand-A" }],
    });
    expect(parsed.pairs[0]).toMatchObject({ domain: "pair1.example.test", brand: "brand-a" });
  });

  it.each([
    [{ number: 0, ip: "203.0.113.30", domain: "a.com" }],
    [{ number: 1, ip: "2001:db8::1", domain: "a.com" }],
    [{ number: 1, ip: "203.0.113.30", domain: "not a domain" }],
    [{ number: 1, ip: "203.0.113.30", domain: "a.com", extra: true }],
  ])("rejects %j", (row) => {
    expect(pairFileSchema.safeParse({ pairs: [row] }).success).toBe(false);
  });

  it("rejects an empty list", () => {
    expect(pairFileSchema.safeParse({ pairs: [] }).success).toBe(false);
  });
});

describe("DKIM keys", () => {
  it("derives the DNS p= value from the private key", () => {
    const key = generateDkimKey();
    expect(key.privatePem).toContain("BEGIN PRIVATE KEY");
    expect(publicKeyFromPrivate(key.privatePem)).toBe(key.publicKey);
    // 2048-bit RSA SPKI in base64 is 392 characters
    expect(key.publicKey).toMatch(/^MIIBIjAN[A-Za-z0-9+/=]+$/);
    expect(key.publicKey).toHaveLength(392);
  });
});
