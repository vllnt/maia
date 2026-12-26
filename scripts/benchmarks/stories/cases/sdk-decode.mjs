import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { copied } from "../verifier-cases.mjs";

/**
 * The sdk-decode verifier's cases. Its record is what the runner recorded
 * through the `@maiaos/sdk` of the published 0.1.0-canary.431, which holds
 * #596; `before596` is the same run through 0.1.0-canary.424's, published
 * before #596, which reported an unreadable answer to a read as an unknown
 * outcome and the Node's uncorrelated 413 and 426 refusals as a
 * correlation mismatch.
 *
 * @typedef {import("../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../verifier-cases.mjs").World} World
 * @typedef {{ answer: string; call: string; outcome: Record<string, unknown> }} Call
 * @typedef {{ calls: Call[]; sdk: { version?: string } }} Run
 */

const { before596, record: healthy } =
  /** @type {Readonly<{ before596: Run; record: Run }>} */ (
    JSON.parse(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          "../../../fixtures/bench-stories/networking/sdk-decode.json",
        ),
        "utf8",
      ),
    )
  );

/** The CLI's version reply. @param {string} version @returns {World} */
const versionReply = (version) => [
  [
    "version",
    {
      body: { ok: true, result: { command: "version", name: "maia", version } },
    },
  ],
];

/** The replies the sdk-decode verifier passes on: the CLI's version, the SDK's. */
export const world = versionReply(String(healthy.sdk.version));

/** The record the sdk-decode verifier passes on. */
export const record = healthy;

/** The record with `change` applied to a copy. @param {(run: Run) => void} change */
const changed = (change) => {
  const run = copied(healthy);
  change(run);
  return run;
};

/** The record with one call's outcome replaced. @param {string} answer @param {string} call @param {Record<string, unknown>} outcome */
const answered = (answer, call, outcome) =>
  changed((run) => {
    run.calls = run.calls.map((made) =>
      made.answer === answer && made.call === call
        ? { ...made, outcome }
        : made,
    );
  });

const REFUSED_426 = "an uncorrelated 426 protocol_incompatible";

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  [
    /malformed JSON to node\.status failed outcome_unknown, not failed invalid_response/u,
    versionReply(String(before596.sdk.version)),
    before596,
  ],
  [
    /is @maiaos\/sdk 0\.1\.0-canary\.431, not the CLI's 0\.1\.0-canary\.430/u,
    versionReply("0.1.0-canary.430"),
  ],
  [
    /is @maiaos\/sdk undefined, not the CLI's/u,
    [],
    changed((run) => {
      run.sdk = {};
    }),
  ],
  [
    /a correlated answer to node\.shutdown failed outcome_unknown, not succeeded/u,
    [],
    answered("a correlated answer", "node.shutdown", {
      code: "outcome_unknown",
    }),
  ],
  [
    /a plain-text server error to node\.status failed outcome_unknown, not failed invalid_response/u,
    [],
    answered("a plain-text server error", "node.status", {
      code: "outcome_unknown",
    }),
  ],
  [
    /malformed JSON to node\.shutdown failed invalid_response, not failed outcome_unknown/u,
    [],
    answered("malformed JSON", "node.shutdown", { code: "invalid_response" }),
  ],
  [
    /413 frame_too_large to node\.status failed correlation_mismatch, not failed remote_error keeping frame_too_large/u,
    [],
    answered("an uncorrelated 413 frame_too_large", "node.status", {
      code: "correlation_mismatch",
    }),
  ],
  [
    /426 protocol_incompatible to node\.shutdown failed remote_error keeping authentication_failed, not failed remote_error keeping protocol_incompatible/u,
    [],
    answered(REFUSED_426, "node.shutdown", {
      code: "remote_error",
      remote: "authentication_failed",
    }),
  ],
  [
    /no call: an uncorrelated 426 protocol_incompatible to node\.shutdown/u,
    [],
    changed((run) => {
      run.calls = run.calls.filter(
        ({ answer, call }) =>
          answer !== REFUSED_426 || call !== "node.shutdown",
      );
    }),
  ],
  [
    /an unplanned or repeated call: malformed JSON to node\.status/u,
    [],
    changed((run) => {
      const repeated = run.calls.find(
        ({ answer, call }) =>
          answer === "malformed JSON" && call === "node.status",
      );
      if (repeated !== undefined) run.calls.push(repeated);
    }),
  ],
];
