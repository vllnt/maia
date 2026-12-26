import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { copied } from "../verifier-cases.mjs";

/**
 * The preview-stop verifier's cases: the run's record and the Node's
 * answer to `maia session show`; `preview-stop.test.mjs` plants the rest
 * of its mistakes.
 *
 * @typedef {import("../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../verifier-cases.mjs").World} World
 * @typedef {{ after?: unknown; before?: unknown; start: { code?: unknown; error?: unknown }; stop: { code?: unknown } }} Run
 */

const stories = join(dirname(fileURLToPath(import.meta.url)), "..");
/** @type {{ record: Run; world: World }} */
const recorded = JSON.parse(
  readFileSync(
    join(stories, "../../fixtures/bench-stories/sessions/preview-stop.json"),
    "utf8",
  ),
);

/** The replies the preview-stop verifier passes on. */
export const world = recorded.world;

/** The record the preview-stop verifier passes on. */
export const record = recorded.record;

/** The record with the dev server still running after the stop. */
const leaked = copied(recorded.record);
leaked.after = 1;

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  [/1 process\(es\) of the dev server still ran/u, world, leaked],
];
