import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { LocalNodeClient } from "@maiaos/sdk";

/** What a feature area's seed gets from the base seed. */
export type SeedContext = {
  /** The test Node, as the seed's own credential reaches it. */
  readonly client: LocalNodeClient;
  /** The Project the base seed registered. */
  readonly projectId: string;
  /** The test Node's temporary root: write nothing outside it. */
  readonly root: string;
};

/** A feature area's seed: what its specs need on the test Node beyond the base seed. */
export type AreaSeed = (context: SeedContext) => Promise<void>;

const HERE = fileURLToPath(new URL(".", import.meta.url));
const AREA_SEED = /^seed-([a-z][a-z0-9-]*)\.ts$/u;

const isAreaSeed = (value: unknown): value is AreaSeed =>
  typeof value === "function";

const seedOf = async (file: string): Promise<AreaSeed> => {
  const exported: { readonly seed?: unknown } = await import(
    pathToFileURL(join(HERE, file)).href
  );
  if (!isAreaSeed(exported.seed))
    throw new Error(`${file} must export a seed function.`);
  return exported.seed;
};

/** The `seed-<area>.ts` files in this folder, in name order. */
export const areaSeedFiles = async (): Promise<readonly string[]> => {
  const names = await readdir(HERE);
  return names.filter((name) => AREA_SEED.test(name)).sort();
};

/**
 * Runs the seed of every `seed-<area>.ts` in this folder, one after another
 * in name order, after the base seed, and names the areas that seeded. A new
 * area adds its file and edits no shared one.
 */
export const seedAreas = async (
  context: SeedContext,
): Promise<readonly string[]> => {
  const files = await areaSeedFiles();
  return files.reduce<Promise<readonly string[]>>(
    (previous, file) =>
      previous.then(async (seeded) => {
        const seed = await seedOf(file);
        await seed(context);
        return [...seeded, file.replace(AREA_SEED, "$1")];
      }),
    Promise.resolve([]),
  );
};
