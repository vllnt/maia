import { readFileSync } from "node:fs";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): the
 * version of the `@maiaos/sdk` the CLI under test depends on, and each call
 * it made through that SDK against a stand-in Node API, with the result or
 * the error it raised. The verifier checks the SDK is the CLI's own, by
 * version, and that each answer the SDK cannot read fails a read as an
 * invalid response and leaves a mutation's outcome unknown, while the
 * Node's uncorrelated 413 and 426 refusals keep their codes.
 * @typedef {Readonly<{ code?: unknown; ok?: unknown; remote?: unknown }>} Outcome
 * @typedef {Readonly<{ answer?: unknown; call?: unknown; outcome?: Outcome }>} Call
 * @typedef {Readonly<{ calls?: ReadonlyArray<Call>; sdk?: Readonly<{ version?: unknown }> }>} Run
 */

/** Unreadable answers: a read's fails as invalid, a mutation's outcome stays unknown. */
const UNREADABLE = [
  "a result with a field the contract does not hold",
  "a plain-text server error",
  "malformed JSON",
];

/** The Node's refusals before it reads the request's identity, with the code each keeps. */
const REFUSALS = [
  ["an uncorrelated 413 frame_too_large", "frame_too_large"],
  ["an uncorrelated 426 protocol_incompatible", "protocol_incompatible"],
];

/** Each call the record must hold and the outcome it must have, as text. @type {ReadonlyMap<string, string>} */
const EXPECTED = new Map([
  ["a correlated answer to node.shutdown", "succeeded"],
  ...UNREADABLE.flatMap((answer) => [
    /** @type {const} */ ([
      `${answer} to node.status`,
      "failed invalid_response",
    ]),
    /** @type {const} */ ([
      `${answer} to node.shutdown`,
      "failed outcome_unknown",
    ]),
  ]),
  ...REFUSALS.flatMap(([answer, code]) =>
    ["node.status", "node.shutdown"].map(
      (call) =>
        /** @type {const} */ ([
          `${String(answer)} to ${call}`,
          `failed remote_error keeping ${String(code)}`,
        ]),
    ),
  ),
]);

/** An outcome as text. @param {Outcome | undefined} outcome */
const said = (outcome) => {
  if (outcome?.ok === true) return "succeeded";
  const kept =
    outcome?.remote === undefined ? "" : ` keeping ${String(outcome.remote)}`;
  return `failed ${String(outcome?.code)}${kept}`;
};

/** The runner's record. @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined) unsupported("the runner recorded no SDK calls");
  const run = /** @type {Run} */ (JSON.parse(readFileSync(path, "utf8")));
  return run;
};

/** The SDK the runner called is the one the CLI under test ships, by version. @param {Run} run */
const checkVersion = (run) => {
  const cli = read("version").version;
  expect(
    run.sdk?.version === cli,
    `the SDK called is @maiaos/sdk ${String(run.sdk?.version)}, not the CLI's ${cli}`,
  );
};

/** Each planned call ran once and had its outcome. @param {Run} run */
const checkCalls = (run) => {
  const calls = (run.calls ?? []).map(({ answer, call, outcome }) => ({
    name: `${String(answer)} to ${String(call)}`,
    outcome: said(outcome),
  }));
  const named = calls.map(({ name }) => name);
  const missing = [...EXPECTED.keys()].filter((name) => !named.includes(name));
  expect(missing.length === 0, `no call: ${missing.join("; ")}`);
  const extra = named.filter(
    (name, index) => !EXPECTED.has(name) || named.indexOf(name) !== index,
  );
  expect(
    extra.length === 0,
    `an unplanned or repeated call: ${extra.join("; ")}`,
  );
  const wrong = calls.flatMap(({ name, outcome }) =>
    EXPECTED.get(name) === outcome
      ? []
      : [`${name} ${outcome}, not ${String(EXPECTED.get(name))}`],
  );
  expect(wrong.length === 0, wrong.join("; "));
};

verify(import.meta.url, () => {
  const run = recorded();
  checkVersion(run);
  checkCalls(run);
});
