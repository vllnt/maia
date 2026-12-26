import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { copied } from "../../verifier-cases.mjs";

/**
 * The setup-confirm-scripts verifier's cases. Its record and world
 * (`scripts/fixtures/bench-stories/onboarding/setup-confirm-scripts.json`) are the
 * redacted record and replies of a `canary-verify` run with recording on,
 * against 0.1.0-canary.453. That run predates the verifier's
 * `receipt show` of each confirm's command, so the world adds those two
 * replies by hand: each the receipt its confirm printed, as
 * `receipt.get` answers it, with the result the Node stores for a
 * confirm (its Session and digest). The failures change the fields the verifier
 * reads and no other, and take the Session IDs and digests from the
 * record, so they hold on whatever a later run records.
 *
 * @typedef {import("../../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../../verifier-cases.mjs").Reply} Reply
 * @typedef {import("../../verifier-cases.mjs").World} World
 * @typedef {{ code: unknown; stderr: unknown; stdout: unknown }} Printed
 * @typedef {{ command: unknown; files: Array<Record<string, unknown>> }} Script
 * @typedef {Record<string, unknown> & { receipt: Record<string, unknown> & { target: Record<string, unknown> }; dev: Script; setup: Script; teardown: Script }} Result a command's result, as its body holds it
 * @typedef {"confirmedA" | "confirmedB" | "previewA" | "previewB"} Step
 * @typedef {Record<Step, Printed> & { a: unknown; b: unknown; resumedA: unknown; resumedB: unknown }} Run
 * @typedef {{ kind: string; payload: Record<string, unknown>; subject: Record<string, unknown>; v: number }} Outcome
 */

const { record: healthy, world: replied } =
  /** @type {Readonly<{ record: Run; world: World }>} */ (
    JSON.parse(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          "../../../../fixtures/bench-stories/onboarding/setup-confirm-scripts.json",
        ),
        "utf8",
      ),
    )
  );

/** The record the setup-confirm-scripts verifier passes on. */
export const record = healthy;

const A = String(healthy.a);
const B = String(healthy.b);
const FIRST = "the first coding Session";
const SECOND = "the second coding Session";
const PIPED = `the piped confirm (--confirm-stdin) of ${FIRST}`;
const YES = `--yes of ${SECOND}`;
const EVENTS_KEY = "events read --kind session.setup.completed --limit 100";

/** What a recorded step's result holds. @param {Step} key @returns {Result} */
const resultOf = (key) => {
  const body = /** @type {{ result: { result: Result } }} */ (
    JSON.parse(String(healthy[key].stdout))
  );
  return body.result.result;
};

const DIGEST_A = String(resultOf("previewA").setupDigest);
const DIGEST_B = String(resultOf("previewB").setupDigest);
const OTHER_DIGEST = "f".repeat(64);

/**
 * `receipt show`'s reply for a confirm: its receipt and stored result.
 * @param {Record<string, unknown>} receipt @param {Record<string, unknown>} result @returns {readonly [string, Reply]}
 */
const storedReply = (receipt, result) => [
  `receipt show ${String(receipt.commandId)}`,
  {
    body: {
      ok: true,
      result: {
        command: "receipt.show",
        result: { method: "receipt.get", receipt, result },
      },
    },
  },
];

/** A confirm step's `receipt show` reply, as the Node stores its receipt. @param {"confirmedA" | "confirmedB"} key @param {Record<string, unknown>} [result] */
const storedOf = (key, result) => {
  const { receipt, sessionId, setupDigest } = resultOf(key);
  return storedReply(receipt, result ?? { sessionId, setupDigest });
};

/** The fake CLI's replies the verifier passes on: the recorded ones and each confirm's stored receipt. @type {World} */
export const world = [
  ...replied,
  storedOf("confirmedA"),
  storedOf("confirmedB"),
];

/** The record with `change` applied to a copy. @param {(run: Run) => void} change */
const changed = (change) => {
  const run = copied(healthy);
  change(run);
  return run;
};

/** The record with a step's fields replaced. @param {Step} key @param {Partial<Printed>} fields */
const withRun = (key, fields) =>
  changed((run) => {
    run[key] = { ...run[key], ...fields };
  });

/** The record with `change` applied to a step's result on standard output. @param {Step} key @param {(result: Result) => void} change */
const withResult = (key, change) =>
  changed((run) => {
    const body = /** @type {{ result: { result: Result } }} */ (
      JSON.parse(String(run[key].stdout))
    );
    change(body.result.result);
    run[key].stdout = JSON.stringify(body);
  });

/** The record without one of its fields. @param {string} key */
const without = (key) =>
  changed((run) => {
    Reflect.deleteProperty(run, key);
  });

/** A pattern for `text` as written. @param {string} text */
const literally = (text) =>
  new RegExp(text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`), "u");

/** The CLI's refusal of a piped preview it cannot confirm (`invalidPreview` of the CLI's `two-phase.ts`), before #620. */
const INVALID_PREVIEW = {
  code: 64,
  stderr: JSON.stringify({
    error: {
      code: "invalid_argument",
      message:
        "The piped preview is invalid; pipe the output of the same command with '--json --dry-run'.",
    },
    ok: false,
  }),
  stdout: "",
};

/** The words a resume refused before #620 left in the record. */
const RESUME_REFUSED =
  "maia session resume exited 70: the Session's setup waits for a person's confirmation";

export {
  A,
  B,
  changed,
  DIGEST_A,
  DIGEST_B,
  EVENTS_KEY,
  FIRST,
  INVALID_PREVIEW,
  literally,
  OTHER_DIGEST,
  PIPED,
  resultOf,
  RESUME_REFUSED,
  SECOND,
  storedOf,
  storedReply,
  without,
  withResult,
  withRun,
  YES,
};
