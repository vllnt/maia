import { cpSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * `next build` leaves the standalone server without the browser assets and
 * the `public` files: Next expects a CDN or a copy beside the server. The
 * copy is this app's run script, so `pnpm start` serves the whole app from
 * `.next/standalone`, the preview frame's document
 * (`public/html-preview/frame.html`) included.
 */
const path = (relative: string) =>
  fileURLToPath(new URL(relative, import.meta.url));

const source = path("../../.next/static");

if (!existsSync(source))
  throw new Error("Run `next build` first: .next/static is missing.");

cpSync(source, path("../../.next/standalone/apps/web/.next/static"), {
  recursive: true,
});
cpSync(path("../../public"), path("../../.next/standalone/apps/web/public"), {
  recursive: true,
});
