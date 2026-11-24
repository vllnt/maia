import { fileURLToPath } from "node:url";

import type { NextConfig } from "next";

const development = process.env.NODE_ENV === "development";

/**
 * Next serves the app's own security headers, so the HTTPS front that maps `/`
 * to Next and `/panel/` to the Node adds none.
 *
 * Scripts and styles keep `'unsafe-inline'`, the least a Next page needs:
 * the App Router streams its payload in inline scripts, and the theme script
 * sets the theme class before first paint. A nonce would drop it, but a nonce
 * needs a per-request proxy and dynamic rendering of every page. This app
 * renders no user-controlled HTML, and `connect-src 'self'` still keeps a
 * script from sending data to another origin. `'unsafe-eval'` belongs to
 * development alone (React's debugging tools); a production build never gets it.
 */
const policy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${development ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  `connect-src 'self'${development ? " ws://127.0.0.1:* wss://127.0.0.1:*" : ""}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: policy },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), geolocation=(), microphone=()",
  },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
];

const revision = process.env.MAIA_SOURCE_REVISION;

/**
 * A release build names its build after the release commit, so a build of one
 * commit always has the same name: Next's own name is random on every build,
 * and it reaches the asset paths and the build manifests. Without the variable
 * (development, a plain build) the config sets none and Next picks its own.
 */
const buildId =
  revision === undefined || revision === ""
    ? {}
    : { generateBuildId: () => revision };

const config: NextConfig = {
  ...buildId,
  allowedDevOrigins: ["127.0.0.1"],
  headers: () =>
    Promise.resolve([{ headers: securityHeaders, source: "/:path*" }]),
  output: "standalone",
  // The repository root, so the standalone build traces the workspace packages.
  outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
  poweredByHeader: false,
  reactStrictMode: true,
};

export default config;
