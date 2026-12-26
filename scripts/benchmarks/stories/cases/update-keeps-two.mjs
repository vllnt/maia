import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { makeTemporaryDirectory } from "../../../lib/temporary-directory.mjs";
import { changedIn } from "../verifier-cases.mjs";

/**
 * The update-keeps-two verifier's cases: what a published canary with the
 * clean-up of installed versions did and answered. The verifier reads the
 * run's record and the Maia home's `versions/`, so `environment` writes the
 * record and a home holding the two releases it kept. The changes to the
 * record and the home are in `update-keeps-two.test.mjs`.
 *
 * @typedef {import("../verifier-cases.mjs").World} World
 * @typedef {{ releases: { oldest: string; target: string } }} Run
 */

const stories = join(dirname(fileURLToPath(import.meta.url)), "..");
/** @type {{ after: { record: Run; world: World } }} */
const recorded = JSON.parse(
  readFileSync(
    join(stories, "../../fixtures/bench-stories/updates/update-keeps-two.json"),
    "utf8",
  ),
);

/** The replies the update-keeps-two verifier passes on. */
export const world = recorded.after.world;

/** Each change to the replies that must fail the verifier, with its reason. @type {ReadonlyArray<readonly [RegExp, World]>} */
export const failures = [
  [
    /the update targets \S+, not the CLI's 0\.1\.0-canary\.999/u,
    changedIn(world, "version", (result) => {
      result.version = "0.1.0-canary.999";
    }),
  ],
];

/**
 * The run's record (`MAIA_BENCH_EXPECTED`) and a Maia home (`MAIA_HOME`)
 * whose `versions/` holds the two releases the run kept, written once into a
 * scratch folder this process removes when it exits.
 */
const scratch = (() => {
  const { path: folder } = makeTemporaryDirectory(
    join(tmpdir(), "maia-update-keeps-two-cases-"),
  );
  const { oldest, target } = recorded.after.record.releases;
  [oldest, target].forEach((version) => {
    mkdirSync(join(folder, "maia-home", "versions", version), {
      recursive: true,
    });
  });
  const record = join(folder, "run.json");
  writeFileSync(record, JSON.stringify(recorded.after.record));
  return { home: join(folder, "maia-home"), record };
})();

/** The verifier reads the run's record and the home's `versions/`. */
export const environment = () => ({
  ["MAIA_BENCH_EXPECTED"]: scratch.record,
  ["MAIA_HOME"]: scratch.home,
});
