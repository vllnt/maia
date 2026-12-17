import { readFileSync } from "node:fs";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): the count
 * of the dev server's processes while the preview's start waited for it to
 * listen (`before`) and once the stop and the start answered (`after`),
 * the exit code and error code of the start and of the Session's stop,
 * whether the start still waited when the stop went out (`waiting`), and
 * the Session, which the verifier reads from the Node.
 * @typedef {Readonly<{ code?: unknown; error?: unknown }>} Exit
 * @typedef {Readonly<{ after?: unknown; before?: unknown; session?: unknown; start?: Exit; stop?: Exit; waiting?: unknown }>} Run
 */

/** The code a preview start fails with once a stop ended it. */
const STOPPED = "browser_preview_failed";

/** The processes of the story's dev server once it runs: a child and the waiting shell. */
const SERVER_PROCESSES = 2;

/** The runner's record. @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined) unsupported("the runner recorded no preview");
  const run = /** @type {Run} */ (JSON.parse(readFileSync(path, "utf8")));
  return run;
};

/** A value as JSON text, for a reason. @param {unknown} value */
const shown = (value) => JSON.stringify(value) ?? "nothing";

/** Whether `value` is a count of processes. @param {unknown} value @returns {value is number} */
const isCount = (value) => Number.isInteger(value) && Number(value) >= 0;

/**
 * The Node holds the recorded Session as stopped.
 * @param {unknown} session
 */
const sessionStopped = (session) => {
  expect(typeof session === "string", "the runner recorded no Session");
  /** @type {{ session?: { state?: unknown } }} */
  const held = /** @type {never} */ (read("session", "show", session));
  expect(
    held.session?.state === "stopped",
    `the Session is ${shown(held.session?.state)}, not stopped`,
  );
};

verify(import.meta.url, () => {
  const { after, before, session, start, stop, waiting } = recorded();
  sessionStopped(session);
  expect(
    isCount(before) && before >= SERVER_PROCESSES,
    `${shown(before)} process(es) of the dev server ran while the start waited, not both`,
  );
  expect(
    waiting === true,
    `the preview start had answered before maia session stop went out (waiting: ${shown(waiting)})`,
  );
  expect(
    stop?.code === 0,
    `maia session stop exited ${shown(stop?.code)}, not 0`,
  );
  expect(
    typeof start?.code === "number" && start.code !== 0,
    `the preview start stopped by the Session's end exited ${shown(start?.code)}`,
  );
  expect(
    start.error === STOPPED,
    `the preview start stopped by the Session's end failed with ${shown(start.error)}, not ${STOPPED}`,
  );
  expect(
    isCount(after) && after === 0,
    `${shown(after)} process(es) of the dev server still ran once the stop and the start answered`,
  );
});
