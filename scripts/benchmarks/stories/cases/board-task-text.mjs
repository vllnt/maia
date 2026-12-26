import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The board-task-text verifier's cases: the record of a canary with the
 * fix and the Node's answer to the Workspace's task list; the record of
 * the canary before it must fail. `board-task-text.test.mjs` plants the
 * rest of its mistakes.
 *
 * @typedef {import("../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../verifier-cases.mjs").World} World
 * @typedef {{ record: unknown; world: World }} Recording
 */

const stories = join(dirname(fileURLToPath(import.meta.url)), "..");
/** @type {{ after: Recording; before: Recording }} */
const recorded = JSON.parse(
  readFileSync(
    join(stories, "../../fixtures/bench-stories/sessions/board-task-text.json"),
    "utf8",
  ),
);

/** The replies the board-task-text verifier passes on. */
export const world = recorded.after.world;

/** The record the board-task-text verifier passes on. */
export const record = recorded.after.record;

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  [
    /board tasks create with a text of whitespace alone exited 0/u,
    world,
    recorded.before.record,
  ],
];
