import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { copied } from "../../verifier-cases.mjs";

/**
 * The codex-version verifier's cases. Its record and world
 * (`scripts/fixtures/bench-stories/onboarding/codex-version.json`) are what a
 * `canary-verify` run of `codex-version` with recording on took from
 * 0.1.0-canary.441, the first canary with #610, redacted as the recorder
 * redacts. The failures change the fields the verifier reads and no other,
 * so they hold on whatever a later run records.
 *
 * `before600` is the run through a Node from before #600, which planned
 * every Codex without reading its version; `before610` the run through a
 * Node with #600 and without #610, which read a version past the bound
 * (`isBoundedVersion`) as one from 0.153.0 up and planned it, and planned a
 * Codex whose file changed while `--version` ran; `withoutRecheck` the run
 * through a Node with the bound and without the recheck of the file.
 *
 * @typedef {import("../../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../../verifier-cases.mjs").World} World
 * @typedef {Record<string, unknown>} Printed one command's `{ code, stderr, stdout }`, and the hung Codex's `elapsedMs` and `hung`
 * @typedef {{ bare: Printed; control: Printed; core: Printed; digits: Printed; long: Printed; old: Printed; planted: string; silent: Printed; swapped: Printed; unapproved: Printed }} Run
 * @typedef {"bare" | "control" | "core" | "digits" | "long" | "old" | "silent" | "swapped" | "unapproved"} Key
 * @typedef {Readonly<{ code: string; echoed?: string; exit: number; key: Key; what: string; words: string }>} Refusal
 */

const { record: healthy, world } =
  /** @type {Readonly<{ record: Run; world: World }>} */ (
    JSON.parse(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          "../../../../fixtures/bench-stories/onboarding/codex-version.json",
        ),
        "utf8",
      ),
    )
  );

export { world };

/** The record the codex-version verifier passes on. */
export const record = healthy;

/** The record with `change` applied to a copy. @param {(run: Run) => void} change */
const changed = (change) => {
  const run = copied(healthy);
  change(run);
  return run;
};

/** The record with a run's fields replaced. @param {Key} key @param {Printed} fields */
const withRun = (key, fields) =>
  changed((run) => {
    run[key] = { ...run[key], ...fields };
  });

/** The record without a run. @param {Key} key */
const without = (key) =>
  changed((run) => {
    Reflect.deleteProperty(run, key);
  });

/** A pattern for `text` as written. @param {string} text */
const literally = (text) =>
  new RegExp(text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`), "u");

/** The CLI's error body. @param {string} code @param {string} message */
const refused = (code, message) =>
  JSON.stringify({ error: { code, message, retryable: false }, ok: false });

/** The result of a command as a success body. @param {string} command @param {object} result */
const answered = (command, result) => ({
  ok: true,
  result: { command, result },
});

/** What a plan prints when it plans a Codex. */
const PLANNED = JSON.stringify(
  answered("integration.plan", {
    integration: "codex",
    plan: { planId: "plan_example0002" },
  }),
);

/** A status that shows a Codex a person approved. */
const APPROVED = answered("integration.status", {
  integration: "codex",
  items: [{ authorization: { state: "active" }, nextAction: "none" }],
});

const NO_VERSION = "Codex reported no version Maia can read";
const PLANTED = healthy.planted;
const ORIGINAL = "the original stand-in Codex";
const SILENT = "a Codex whose --version never answers";
const INVALID = { code: "configuration_invalid", exit: 70 };

/** Each Codex past the bound: its run, how a failure names it and the part past the bound. @type {ReadonlyArray<readonly ["core" | "digits" | "long", string, string]>} */
const UNBOUNDED = [
  [
    "digits",
    "a Codex that reports codex-cli 0.153.0+<24 digits>",
    "012345678901234567890123",
  ],
  ["core", "a Codex that reports codex-cli 100000.0.0", "100000"],
  [
    "long",
    "a Codex that reports codex-cli 0.153.1-<17 letters>",
    "abcdefghijklmnopq",
  ],
];

/** Each refused Codex: its run, how a failure names it, its code, exit and words, and what it printed as its version. @type {ReadonlyArray<Refusal>} */
const REFUSED = [
  {
    ...INVALID,
    echoed: "0.0.1",
    key: "old",
    what: "a Codex that reports codex-cli 0.0.1",
    words: "older than 0.153.0",
  },
  { ...INVALID, key: "silent", what: SILENT, words: NO_VERSION },
  {
    ...INVALID,
    echoed: "0.200.0",
    key: "bare",
    what: "a Codex whose --version prints a bare 0.200.0 after an update notice",
    words: NO_VERSION,
  },
  ...UNBOUNDED.map(([key, what, part]) => ({
    ...INVALID,
    echoed: part,
    key,
    what,
    words: NO_VERSION,
  })),
  {
    code: "resource_not_found",
    echoed: "0.170.0",
    exit: 66,
    key: "swapped",
    what: "a Codex whose --version rewrites its own file",
    words: "Codex integration target is unavailable",
  },
];

export {
  APPROVED,
  changed,
  literally,
  NO_VERSION,
  ORIGINAL,
  PLANNED,
  PLANTED,
  REFUSED,
  refused,
  SILENT,
  UNBOUNDED,
  without,
  withRun,
};
