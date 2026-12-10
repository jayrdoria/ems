import { describe, expect, it } from "vitest";
import { buildNginxConfig, type NginxInput } from "./config";

const input: NginxInput = {
  appHost: "app.ems-app.test",
  trackingHosts: ["track.one.test", "track.two.test"],
  withCertificate: new Set(["app.ems-app.test", "track.one.test"]),
  certsPath: "/etc/letsencrypt",
  webroot: "/var/www/certbot",
  upstream: "http://web:3000",
  maxUploadBytes: 100_000_000,
};

/** The server block whose server_name is exactly `host` on 443. */
function httpsBlock(config: string, host: string): string | undefined {
  return config
    .split(/\n(?=# |server \{)/)
    .find((b) => b.includes("listen 443 ssl;") && b.includes(`server_name ${host};`));
}

describe("buildNginxConfig", () => {
  const config = buildNginxConfig(input);

  it("serves ACME challenges and redirects everything else to https on port 80", () => {
    expect(config).toContain("server_name app.ems-app.test track.one.test track.two.test;");
    expect(config).toContain("location /.well-known/acme-challenge/");
    expect(config).toContain("return 301 https://$host$request_uri;");
  });

  it("only writes https blocks for hosts that have a certificate", () => {
    expect(httpsBlock(config, "app.ems-app.test")).toBeDefined();
    expect(httpsBlock(config, "track.one.test")).toBeDefined();
    expect(httpsBlock(config, "track.two.test")).toBeUndefined();
    expect(config).toContain("without a certificate yet (http only): track.two.test");
  });

  it("exposes only tracking, unsubscribe and page assets on tracking hosts", () => {
    const block = httpsBlock(config, "track.one.test") ?? "";
    const locations = [...block.matchAll(/location ([^{]+)\{/g)].map((m) => m[1]?.trim());
    expect(locations).toEqual(["/api/v1/t/", "/u/", "/_next/", "= /favicon.ico", "/"]);
    expect(block).toMatch(/location \/ \{\s+return 404;/);
    expect(block).toContain("client_max_body_size 64k;");
  });

  it("proxies the dashboard with the client IP and streams uploads", () => {
    const block = httpsBlock(config, "app.ems-app.test") ?? "";
    expect(block).toContain("proxy_set_header X-Real-IP $remote_addr;");
    expect(block).toContain("proxy_request_buffering off;");
    expect(block).toContain("client_max_body_size 110m;");
    expect(block).toContain(
      "ssl_certificate /etc/letsencrypt/live/app.ems-app.test/fullchain.pem;",
    );
  });

  it("refuses unknown host names and re-resolves the web container", () => {
    expect(config).toContain("ssl_reject_handshake on;");
    expect(config).toMatch(/listen 80 default_server;[\s\S]*return 444;/);
    expect(config).toContain("resolver 127.0.0.11");
    expect(config).toContain("set $ems_upstream http://web:3000;");
  });
});
