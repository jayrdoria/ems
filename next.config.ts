import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

/** Sent on every response. The page CSP (with a nonce) is set per request in middleware. */
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  },
  ...(isProd
    ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]
    : []),
];

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  reactStrictMode: true,
  // Node-only queue library: load it from node_modules at runtime instead of bundling it
  // (bundling trips over its optional @valkey/valkey-glide client).
  serverExternalPackages: ["bullmq"],
  // Home is the dashboard. A plain HTTP redirect, so it works the same on a full page load and
  // on the client navigation that follows sign-in.
  async redirects() {
    return [{ source: "/", destination: "/dashboard", permanent: false }];
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // API responses never load or embed anything (middleware does not run for /api).
      {
        source: "/api/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "default-src 'none'; frame-ancestors 'none'" },
        ],
      },
    ];
  },
};

export default nextConfig;
