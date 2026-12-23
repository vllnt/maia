import { fileURLToPath } from "node:url";

import type { NextConfig } from "next";

import {
  FRAME_HEADERS,
  FRAME_PATH,
} from "./src/html-preview/protocol/policy.ts";

const development = process.env.NODE_ENV === "development";

/**
 * The origin of a TLS proxy in front of the dev server, from
 * `pnpm dev:web start --public https://<host>[:<port>]`. Development alone
 * reads it, and no host name belongs in the repository: the proxy's host may
 * load the dev assets and open the hot-reload socket (`wss` on the proxy's
 * port).
 */
const proxy = (() => {
  const origin = process.env.MAIA_WEB_PUBLIC_ORIGIN;
  if (!development || origin === undefined || origin === "") return;
  const url = new URL(origin);
  if (url.protocol !== "https:") {
    throw new Error("MAIA_WEB_PUBLIC_ORIGIN must be an https origin.");
  }
  return url;
})();

/**
 * The dist directory of `pnpm dev:web`'s server, read in development. Next
 * locks the dist directory of a dev server, so a second `next dev` in this
 * checkout (a bare run, another agent's) and `next build` never share it.
 */
const developmentDistribution = development
  ? process.env.MAIA_WEB_DIST_DIR
  : undefined;

/**
 * Next serves the app's own security headers, so the HTTPS front that maps `/`
 * to Next and `/panel/` to the Node adds none.
 *
 * Scripts and styles keep `'unsafe-inline'`, the least a Next page needs:
 * the App Router streams its payload in inline scripts, and the theme script
 * sets the theme class before first paint. A nonce would drop it, but a nonce
 * needs a per-request proxy and dynamic rendering of every page. The app's
 * own pages render no user-controlled HTML, and `connect-src 'self'` still
 * keeps a script from sending data to another origin. `'unsafe-eval'` belongs
 * to development alone (React's debugging tools); a production build never
 * gets it.
 *
 * HTML an agent wrote runs in one place: a sandboxed frame on the frame
 * document (`src/html-preview`), which gets its own policy below instead of
 * this one. `frame-src 'self'` lets the app frame that document and nothing
 * from another origin.
 */
const policy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${development ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  `connect-src 'self'${development ? " ws://127.0.0.1:* wss://127.0.0.1:*" : ""}${proxy === undefined ? "" : ` ${proxy.origin} wss://${proxy.host}`}`,
  "frame-src 'self'",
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

/**
 * `MAIA_WEB_OUTPUT=export` (`pnpm build:export`) builds the static export a
 * host serves as local content: `out/`, one page per route as
 * `<path>.html`, the shell at `out/index.html` and `out/preview.html`. An
 * export sends no headers, so the host supplies them (README "Static
 * export"). Without the variable the build is the standalone server.
 */
const exported = process.env.MAIA_WEB_OUTPUT === "export";

/**
 * The standalone server answers every deep `/preview/*` address with the
 * one `/preview` page, as the export's host does; after the file routes, so
 * `/preview/sign-in` keeps its own page. The page reads the address on the
 * client (`src/screens`).
 */
const ONE_PREVIEW_PAGE = {
  afterFiles: [{ destination: "/preview", source: "/preview/:path+" }],
  beforeFiles: [],
  fallback: [],
};

const output: Pick<NextConfig, "headers" | "output" | "rewrites"> = exported
  ? { output: "export" }
  : {
      // The last entry that names a header wins, so the frame document keeps
      // the other security headers and swaps the three of its own.
      headers: () =>
        Promise.resolve([
          { headers: securityHeaders, source: "/:path*" },
          { headers: FRAME_HEADERS, source: FRAME_PATH },
        ]),
      output: "standalone",
      rewrites: () => Promise.resolve(ONE_PREVIEW_PAGE),
    };

const config: NextConfig = {
  ...buildId,
  ...output,
  ...(developmentDistribution === undefined || developmentDistribution === ""
    ? {}
    : { distDir: developmentDistribution }),
  // The repository writes AGENTS.md and its CLAUDE.md copy (pnpm guides:write); next dev adds no block.
  agentRules: false,
  allowedDevOrigins: [
    "127.0.0.1",
    ...(proxy === undefined ? [] : [proxy.hostname]),
  ],
  // The dev badge sits over the shell's bottom-left Settings row; the terminal has the same news.
  devIndicators: false,
  experimental: { agentUpgrade: false },
  // The repository root, so the standalone build traces the workspace packages.
  outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
  poweredByHeader: false,
  reactStrictMode: true,
};

export default config;
