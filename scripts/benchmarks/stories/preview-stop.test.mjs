import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "../../lib/process.mjs";

/**
 * The preview-stop verifier on one run's record and the Node's answer to
 * its read. Each case changes one value and must fail the verifier for
 * its own reason.
 *
 * @typedef {{ code?: unknown; error?: unknown }} Exit
 * @typedef {{ after?: unknown; before?: unknown; session?: unknown; start: Exit; stop: Exit; waiting?: unknown }} Run
 * @typedef {{ body: { ok: boolean; result: { result: { session: Record<string, unknown> } } }; status?: number }} Reply
 * @typedef {Array<[string, Reply]>} World
 * @typedef {Readonly<{ record?: boolean; run?: (run: Run) => void; world?: (world: World) => void }>} Change one case's change
 */

const here = dirname(fileURLToPath(import.meta.url));
const verifier = join(here, "verifiers/preview-stop.mjs");
const fake = join(here, "../../fixtures/bench-stories/fakes/fake-maia.sh");
/** @type {{ record: Run; world: World }} */
const recorded = JSON.parse(
  readFileSync(
    join(here, "../../fixtures/bench-stories/sessions/preview-stop.json"),
    "utf8",
  ),
);
const scratch = mkdtempSync(join(tmpdir(), "maia-preview-stop-"));
test.after(() => {
  rmSync(scratch, { force: true, recursive: true });
});
const cli = join(scratch, "maia");
writeFileSync(cli, `#!/bin/sh\nexec /bin/sh "${fake}" "$@"\n`, {
  mode: 0o755,
});

/** The replies folder the fake CLI reads. @param {string} folder @param {World} world */
const repliesIn = (folder, world) => {
  const replies = join(folder, "replies");
  mkdirSync(replies);
  world.forEach(([key, { body, status = 0 }]) => {
    const file = join(replies, key.replaceAll(" ", "_"));
    writeFileSync(`${file}.json`, JSON.stringify(body));
    if (status !== 0) writeFileSync(`${file}.status`, String(status));
  });
  return replies;
};

/**
 * The verifier's exit status and reason on the recorded run, changed
 * first by `change`; without `record` the run has no record.
 * @param {Change} [change]
 */
const verdict = ({ record = true, run, world } = {}) => {
  const folder = mkdtempSync(join(scratch, "run-"));
  /** @type {World} */
  const changedWorld = JSON.parse(JSON.stringify(recorded.world));
  world?.(changedWorld);
  /** @type {Run} */
  const changed = JSON.parse(JSON.stringify(recorded.record));
  run?.(changed);
  const expected = join(folder, "run.json");
  writeFileSync(expected, JSON.stringify(changed));
  const { status, stdout } = runCommand({
    arguments: [verifier],
    command: process.execPath,
    cwd: folder,
    environment: {
      ["FAKE_MAIA_REPLIES"]: repliesIn(folder, changedWorld),
      ["MAIA_BENCH_CLI"]: cli,
      ...(record ? { ["MAIA_BENCH_EXPECTED"]: expected } : {}),
    },
    timeoutMilliseconds: 60_000,
  });
  /** @type {{ reason?: string }} */
  const line = JSON.parse(stdout);
  return { reason: line.reason ?? "", status };
};

/** Each planted mistake: its name, its change and the reason it must fail with. @type {ReadonlyArray<readonly [string, Change, RegExp]>} */
const MISTAKES = [
  [
    "a dev server process left running",
    { run: (run) => (run.after = 1) },
    /1 process\(es\) of the dev server still ran/u,
  ],
  [
    "a count of what still ran that is no count",
    { run: (run) => (run.after = "none") },
    /"none" process\(es\) of the dev server still ran/u,
  ],
  [
    "a start that failed with the wrong code",
    { run: (run) => (run.start.error = "deadline_exceeded") },
    /failed with "deadline_exceeded", not browser_preview_failed/u,
  ],
  [
    "a start that printed no error code",
    { run: (run) => Reflect.deleteProperty(run.start, "error") },
    /failed with nothing, not browser_preview_failed/u,
  ],
  [
    "a start that answered as if the server listened",
    { run: (run) => (run.start.code = 0) },
    /stopped by the Session's end exited 0/u,
  ],
  [
    "a start that never answered",
    { run: (run) => (run.start.code = undefined) },
    /stopped by the Session's end exited nothing/u,
  ],
  [
    "a stop that failed",
    { run: (run) => (run.stop.code = 1) },
    /maia session stop exited 1, not 0/u,
  ],
  [
    "a Session the Node still runs",
    {
      world: (world) => {
        const [, reply] = world[0] ?? [];
        if (reply !== undefined)
          reply.body.result.result.session.state = "running";
      },
    },
    /the Session is "running", not stopped/u,
  ],
  [
    "a run that recorded no Session",
    { run: (run) => Reflect.deleteProperty(run, "session") },
    /the runner recorded no Session/u,
  ],
  [
    "a dev server that never ran",
    { run: (run) => (run.before = 0) },
    /0 process\(es\) of the dev server ran while the start waited, not both/u,
  ],
  [
    "a stop sent once one process of the server ran, not both",
    { run: (run) => (run.before = 1) },
    /1 process\(es\) of the dev server ran while the start waited, not both/u,
  ],
  [
    "a stop sent once the start had answered",
    { run: (run) => (run.waiting = false) },
    /the preview start had answered before maia session stop went out \(waiting: false\)/u,
  ],
  [
    "a count of what ran that is no count",
    { run: (run) => (run.before = -1) },
    /-1 process\(es\) of the dev server ran while the start waited, not both/u,
  ],
];

void test("the preview-stop run passes, and fails on a dev server left running, a start with the wrong answer, a failed stop, a Session still running, or a server that never ran", () => {
  const green = verdict();
  assert.equal(green.status, 0, green.reason);
  const missed = MISTAKES.filter(([, change, reason]) => {
    const { reason: said, status } = verdict(change);
    return status !== 1 || !reason.test(said);
  }).map(([what]) => what);
  assert.deepEqual(missed, [], `${String(missed.length)} mistakes still pass`);
});

void test("the preview-stop verifier cannot judge a run without its record", () => {
  assert.equal(verdict({ record: false }).status, 3);
});
