#!/usr/bin/env node
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

/**
 * Bundles the two serving programs into one file each, with `effect` inside,
 * so a host runs them with a plain `node` and no checkout beside them:
 * `maia-web-swap` (the updater's step) and `maia-web-front` (the front proxy).
 * Each entry keeps its own `#!/usr/bin/env node` line. The output folder is
 * the first argument, or `dist/serve` of this app.
 */
const PROGRAMS = [
  ["maia-web-front", "../state/proxy-main.ts"],
  ["maia-web-swap", "../units/swap-main.ts"],
] as const;

const outdir =
  process.argv[2] ??
  fileURLToPath(new URL("../../../dist/serve", import.meta.url));

await Promise.all(
  PROGRAMS.map(async ([name, source]) => {
    const outfile = join(outdir, name);
    await build({
      bundle: true,
      entryPoints: [fileURLToPath(new URL(source, import.meta.url))],
      format: "cjs",
      logLevel: "warning",
      outfile,
      platform: "node",
      target: "node24",
    });
    await chmod(outfile, 0o755);
  }),
);
