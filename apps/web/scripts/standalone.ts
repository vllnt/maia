import { cpSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * `next build` leaves the standalone server without the browser assets: Next
 * expects a CDN or a copy beside the server. The copy is this app's run
 * script, so `pnpm start` serves the whole app from `.next/standalone`.
 */
const source = fileURLToPath(new URL("../.next/static", import.meta.url));
const target = fileURLToPath(
  new URL("../.next/standalone/apps/web/.next/static", import.meta.url),
);

if (!existsSync(source))
  throw new Error("Run `next build` first: .next/static is missing.");

cpSync(source, target, { recursive: true });
