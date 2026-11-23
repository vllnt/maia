import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "vite";

const ROOT = fileURLToPath(new URL("../probe", import.meta.url));

/** The built test page of `e2e/probe`, and the removal of its folder. */
export type Probe = {
  readonly directory: string;
  readonly remove: () => Promise<void>;
};

/** Builds the test page into a temporary folder, as the panel builds: relative URLs, no inline script. */
export const buildProbe = async (): Promise<Probe> => {
  const directory = await mkdtemp(join(tmpdir(), "maia-panel-probe-"));
  const remove = () => rm(directory, { force: true, recursive: true });
  await build({
    base: "./",
    build: {
      emptyOutDir: true,
      modulePreload: { polyfill: false },
      outDir: directory,
      target: "es2023",
    },
    configFile: false,
    logLevel: "silent",
    root: ROOT,
  }).catch(async (error: unknown) => {
    await remove();
    throw error;
  });
  return { directory, remove };
};
