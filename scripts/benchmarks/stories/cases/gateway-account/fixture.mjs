import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { copied } from "../../verifier-cases.mjs";

/**
 * The gateway-account verifier's cases. Its record and world
 * (`scripts/fixtures/bench-stories/onboarding/gateway-account.json`) are what a
 * `canary-verify` run with recording on took from a published canary.
 * The failures change the fields the verifier reads and no other, and
 * take the Connection ID and command IDs from the record, so they hold on
 * whatever a later run records.
 *
 * @typedef {import("../../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../../verifier-cases.mjs").World} World
 * @typedef {Record<string, unknown>} Printed one command's `{ code, keyShown, stderr, stdout }`
 * @typedef {{ aggregateRevision?: unknown; commandId?: unknown; method?: unknown; state?: unknown; target: { id?: unknown; type?: unknown } }} Receipt
 * @typedef {{ connectionId?: unknown; executor?: unknown; gateway: { baseUrl?: unknown; keyEnv?: unknown }; name?: unknown; revision?: unknown; state?: unknown }} Connection
 * @typedef {{ commandId?: unknown; connection: Connection; connectionId?: unknown; delivery?: unknown; items: Connection[]; keyCustody?: unknown; models?: unknown; note?: unknown; receipt?: Receipt }} Result a command's result, as its body holds it
 * @typedef {{ result: { result: Result } }} Body
 * @typedef {"created" | "disabled" | "enabled" | "listed" | "models" | "referenced" | "replayed" | "shown" | "stale" | "taken"} Step
 * @typedef {Record<Step, Printed> & { baseUrl: unknown; gateway: { requests: Array<Record<string, unknown>>; served?: unknown }; planted: unknown; refusals: Record<string, Printed>; replayKey?: unknown }} Run
 */

const { record: healthy, world } =
  /** @type {Readonly<{ record: Run; world: World }>} */ (
    JSON.parse(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          "../../../../fixtures/bench-stories/onboarding/gateway-account.json",
        ),
        "utf8",
      ),
    )
  );

export { world };

/** The record the gateway-account verifier passes on. */
export const record = healthy;

const PLANTED = String(healthy.planted);
const REPLAY_KEY = String(healthy.replayKey);
const INVALID =
  "Invalid gateway: '--base-url' must be https, or http to a loopback host";

/** What a recorded step's result holds. @param {Step} key @returns {Result} */
const resultOf = (key) => {
  const body = /** @type {Body} */ (JSON.parse(String(healthy[key].stdout)));
  return body.result.result;
};

/** The Connection ID of `gw`, as its creation answered. */
const ID = String(resultOf("created").connection.connectionId);

/** The record with `change` applied to a copy. @param {(run: Run) => void} change */
const changed = (change) => {
  const run = copied(healthy);
  change(run);
  return run;
};

/** The record with a run's fields replaced. @param {Step} key @param {Printed} fields */
const withRun = (key, fields) =>
  changed((run) => {
    run[key] = { ...run[key], ...fields };
  });

/** The record with a refusal's fields replaced. @param {string} key @param {Printed} fields */
const withRefusal = (key, fields) =>
  changed((run) => {
    run.refusals[key] = { ...run.refusals[key], ...fields };
  });

/** The record with `change` applied to a run's result on standard output. @param {Step} key @param {(result: Result) => void} change */
const withResult = (key, change) =>
  changed((run) => {
    const body = /** @type {Body} */ (JSON.parse(String(run[key].stdout)));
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

/** The CLI's error body. @param {string} code @param {string} message */
const refused = (code, message) =>
  JSON.stringify({ error: { code, message, retryable: false }, ok: false });

/**
 * Each refused command: how a failure names it, its code, exit and words,
 * and where the record holds it.
 * @typedef {Readonly<{ code: string; exit: number; replace: (fields: Printed) => Run; remove: () => Run; what: string; words: string }>} Refusal
 */

/** A refusal of `maia login gateway` in the record's `refusals`. @param {string} key @param {string} shape @param {string} words @returns {Refusal} */
const loginRefusal = (key, shape, words) => ({
  code: "invalid_argument",
  exit: 64,
  remove: () =>
    changed((run) => {
      Reflect.deleteProperty(run.refusals, key);
    }),
  replace: (fields) => withRefusal(key, fields),
  what: `maia login gateway with ${shape}`,
  words,
});

/** A refused step of the record. @param {Step} key @param {Omit<Refusal, "remove" | "replace">} refusal @returns {Refusal} */
const stepRefusal = (key, refusal) => ({
  ...refusal,
  remove: () => without(key),
  replace: (fields) => withRun(key, fields),
});

/** @type {ReadonlyArray<Refusal>} */
const REFUSALS = [
  loginRefusal(
    "versionPath",
    "a base URL that ends in /v1",
    "Leave '/v1' out of '--base-url'",
  ),
  loginRefusal(
    "bothSources",
    "a key on standard input and by variable at once",
    "not both",
  ),
  loginRefusal("query", "a base URL with a query", INVALID),
  loginRefusal("remoteHttp", "an http base URL off the loopback", INVALID),
  loginRefusal(
    "variable",
    "a key variable outside MAIA_GATEWAY_API_KEY",
    INVALID,
  ),
  loginRefusal("shortKey", "a key of seven characters", INVALID),
  loginRefusal("name", "a name with an upper-case letter", INVALID),
  stepRefusal("taken", {
    code: "storage_conflict",
    exit: 70,
    what: "maia login gateway for gw under another command ID",
    words: "A connection with this name",
  }),
  stepRefusal("stale", {
    code: "storage_conflict",
    exit: 75,
    what: "maia connection disable gw again at the stale revision 1",
    words: "changed since the expected revision",
  }),
];

export {
  changed,
  ID,
  literally,
  PLANTED,
  REFUSALS,
  refused,
  REPLAY_KEY,
  resultOf,
  without,
  withResult,
  withRun,
};
