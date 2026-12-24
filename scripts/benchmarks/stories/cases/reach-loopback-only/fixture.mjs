import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { writeProc } from "../../../../fixtures/bench-stories/fake-proc.mjs";
import { copied } from "../../verifier-cases.mjs";

/**
 * The listener story's verifier cases. In the story's fixture
 * (`scripts/fixtures/bench-stories/`), the record and every reply the
 * verifier read come from a `canary-verify` run on 0.1.0-canary.458
 * with `record` on, the reply to `status` kept to the fields the
 * verifier reads. The stand-in `/proc` is hand-written on the recorded
 * binds: it holds the recorded Node and three other process trees a
 * planted `status` names:
 * one with an extra wildcard socket, one still on the first listener and
 * none at all. The failures change the fields the verifier reads and no
 * other, and take each method, ID and bind from the record.
 *
 * @typedef {import("../../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../../verifier-cases.mjs").World} World
 * @typedef {Record<string, unknown>} Fields
 * @typedef {Fields & { method: string; result?: Fields; where: string }} Answer
 * @typedef {Fields & { baseline: Fields; controls: Answer[]; invocation: { listener: Fields; loopback: Fields }; probes: Answer[]; reach: Fields & { result?: Fields } }} Run
 * @typedef {{ foreign: string[]; processes: Array<{ parent: number; pid: number; sockets: string[] }> }} Proc
 */

/** The story's committed fixture, which predates the runner's record format 2. */
const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../fixtures/bench-stories/reach-loopback-only.json",
);

const {
  proc,
  record: healthy,
  world,
} = /** @type {Readonly<{ proc: Proc; record: Run; world: World }>} */ (
  JSON.parse(readFileSync(FIXTURE, "utf8"))
);

export { world };

/** The record the story's verifier passes on. */
export const record = healthy;

/** The stand-in `/proc`, written once into a scratch folder this process removes when it exits. */
const procRoot = (() => {
  const folder = mkdtempSync(join(tmpdir(), "maia-reach-loopback-only-"));
  process.once("exit", () => {
    rmSync(folder, { force: true, recursive: true });
  });
  return writeProc(join(folder, "proc"), proc.processes, proc.foreign);
})();

/**
 * The verifier reads where the Node listens from the stand-in `/proc`, and
 * judges the committed fixture, whose record names no format, as that
 * fixture (`MAIA_BENCH_PRE_FORMAT_FIXTURE`), which no run's verifier is
 * told.
 */
export const environment = () => ({
  ["MAIA_BENCH_PRE_FORMAT_FIXTURE"]: FIXTURE,
  ["MAIA_BENCH_PROC"]: procRoot,
});

const METHODS = healthy.probes.map(({ method }) => method);
const API = String(healthy.api);
const BIND = String(healthy.bind);
const CONTROL_BIND = String(healthy.controlBind);
const LISTENER = "on the private-network listener";
const BEARER_ALONE =
  "A private-network request carries the operator's bearer or a pairing secret and nothing else.";
const SESSION = String(healthy.session);
const ROUTINE = String(healthy.routine);

/** A pattern for `text` as written. @param {string} text */
const literally = (text) =>
  new RegExp(text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`), "u");

/** The record with `change` applied to a copy. @param {(run: Run) => void} change */
const changed = (change) => {
  const run = copied(healthy);
  change(run);
  return run;
};

/** The answer to `method` sent to `where` in a run, to change in place. @param {Run} run @param {"controls" | "probes"} where @param {string} method */
const answerIn = (run, where, method) => {
  const found = run[where].find((answer) => answer.method === method);
  if (found === undefined) throw new Error(`no ${where} answer to ${method}`);
  return found;
};

/** A failure of the record alone. @param {string} text @param {(run: Run) => void} change @returns {Failure} */
const recordFailure = (text, change) => [literally(text), [], changed(change)];

/** A failure of one answer's fields. @param {string} text @param {readonly ["controls" | "probes", string]} answer where it went and its method @param {Fields} fields @returns {Failure} */
const answerFailure = (text, [where, method], fields) =>
  recordFailure(text, (run) => {
    const answer = answerIn(run, where, method);
    Object.entries(fields).forEach(([key, value]) => {
      if (value === undefined) Reflect.deleteProperty(answer, key);
      else answer[key] = value;
    });
  });

export {
  answerFailure,
  answerIn,
  API,
  BEARER_ALONE,
  BIND,
  changed,
  CONTROL_BIND,
  healthy,
  LISTENER,
  literally,
  METHODS,
  recordFailure,
  ROUTINE,
  SESSION,
};
