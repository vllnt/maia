import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  runProgram,
  sandboxFixture,
  startDocumented,
  tearDown,
} from "./measure-node.mjs";
import { runVerifier, verifiedRuns } from "./verified-story.mjs";

/**
 * The updater-state story's runner: on a sandboxed Node of the build under
 * test, `maia node update show` and `check` run on an updater state file
 * whose check time is the last millisecond of year 9999, then on one whose
 * check time lies past it. Then `show`, `check` and `status` run on a file
 * with all six of its times at 0, then on one with all six at the last
 * millisecond of year 9999, then on each file that puts one time a
 * millisecond out of range, at -1 beside the others at 0 or at the first
 * millisecond of year 10000 beside the others at the last of 9999. Last it
 * sets the update policy at the revision read and again at that revision,
 * now stale. It writes each file as the Node's own: its owner alone can
 * write it, whatever the umask, since the Node refuses any other before it
 * reads a time. It records each command's exit code, error and the check
 * time its result holds; the story's verifier judges the record
 * (`MAIA_BENCH_EXPECTED`).
 *
 * @typedef {import("./measure.mjs").Options} Options
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {Readonly<{ checkedAt?: unknown; code?: unknown; exit: number | null; message?: unknown; retryable?: unknown }>} Outcome what a command printed: its exit code, the check time its result holds, and its error's code, message and retryability when it failed
 * @typedef {Readonly<{ name: string; outcome: Outcome }>} Step
 * @typedef {Record<string, unknown>} State an updater state file's content
 * @typedef {{ available: { channel: string; checkedAt: number; version: string }; nodes: { "local|local|~/.maia|default": { busy: { since: number; version: string }; reachedAt: number; requested: { at: number; version: string } } }; web: { failure: { at: number; attempts: number; text: string; version: string }; live: { at: number; version: string } } }} Timed a state file holding all six times
 */

const STORY = "updater-state";

/** The last millisecond of year 9999, the latest time the Node reads. */
const LAST_CHECK_TIME = 253_402_300_799_999;

/** A check time past the last millisecond of year 9999, which no date holds. */
const FAR_CHECK_TIME = 1e20;

/**
 * This Node's record in the updater's state: a key the Node reads as its
 * own, a local record of the default profile. The Node decodes the whole
 * file before it looks any record up, so a bad time anywhere refuses it.
 */
const OWN_NODE = "local|local|~/.maia|default";

const VERSION = "0.1.0";

/** A failed web step at `time`, with the companions the Node requires. @param {number} time */
const failureAt = (time) => ({
  at: time,
  attempts: 1,
  text: "The web app did not start.",
  version: VERSION,
});

/**
 * An updater state file with all six of its times at `time`.
 * @param {number} time @returns {Timed}
 */
const everyTimeAt = (time) => ({
  available: { channel: "canary", checkedAt: time, version: VERSION },
  nodes: {
    [OWN_NODE]: {
      busy: { since: time, version: VERSION },
      reachedAt: time,
      requested: { at: time, version: VERSION },
    },
  },
  web: { failure: failureAt(time), live: { at: time, version: VERSION } },
});

/**
 * Each time an updater state file holds, by the path a step names, and how
 * to set it in a file `everyTimeAt` made.
 * @type {ReadonlyArray<readonly [string, (state: Timed, time: number) => void]>}
 */
const FIELDS = [
  [
    "available.checkedAt",
    (state, time) => {
      state.available.checkedAt = time;
    },
  ],
  [
    "nodes[local].busy.since",
    (state, time) => {
      state.nodes[OWN_NODE].busy.since = time;
    },
  ],
  [
    "nodes[local].reachedAt",
    (state, time) => {
      state.nodes[OWN_NODE].reachedAt = time;
    },
  ],
  [
    "nodes[local].requested.at",
    (state, time) => {
      state.nodes[OWN_NODE].requested.at = time;
    },
  ],
  [
    "web.failure.at",
    (state, time) => {
      state.web.failure.at = time;
    },
  ],
  [
    "web.live.at",
    (state, time) => {
      state.web.live.at = time;
    },
  ],
];

/** Each time one millisecond out of range, beside the bound it passes, where the file's other times sit. */
const OUT_OF_RANGE = /** @type {const} */ ([
  [-1, 0],
  [LAST_CHECK_TIME + 1, LAST_CHECK_TIME],
]);

/** The commands that read the whole state file. */
const READERS = ["show", "check", "status"];

/** The updater state file of the fixture's default profile. @param {Guarded} fixture */
const stateFileOf = (fixture) =>
  join(
    fixture.root,
    ".local",
    "state",
    "maia",
    "profiles",
    "default",
    "update-state.json",
  );

/** A CLI body's error and result, each empty when it holds none. @param {string} text */
const bodyIn = (text) => {
  try {
    const { error, result } =
      /** @type {{ error?: Record<string, unknown>; result?: { result?: Record<string, unknown> } }} */ (
        JSON.parse(text)
      );
    return { error: error ?? {}, result: result?.result ?? {} };
  } catch {
    return { error: {}, result: {} };
  }
};

/**
 * `maia --json <arguments>` on the fixture: its exit code, the check time
 * its result holds, and its error's code, message and retryability.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} arguments_
 * @returns {Promise<Outcome>}
 */
const outcomeOf = async (fixture, arguments_) => {
  const { code, stderr, stdout } = await runProgram(fixture, [
    "maia",
    "--json",
    ...arguments_,
  ]);
  const { error, result } = bodyIn(stdout.trim() === "" ? stderr : stdout);
  return {
    checkedAt: result.checkedAt,
    code: error.code,
    exit: code,
    message: error.message,
    retryable: error.retryable,
  };
};

/**
 * Writes the fixture's updater state, private to its owner, as the Node
 * requires. @param {string} state @param {State} content
 */
const writeState = async (state, content) => {
  await mkdir(join(state, ".."), { mode: 0o700, recursive: true });
  await writeFile(state, JSON.stringify(content), { mode: 0o600 });
  await chmod(state, 0o600);
};

/** The old steps' file: no record of a Node or the web app, `checkedAt` its one time. @param {number} checkedAt @returns {State} */
const checkedAtOnly = (checkedAt) => ({
  available: { channel: "canary", checkedAt, version: VERSION },
  nodes: {},
});

/** `show` and `check` on the fixture's Node. @param {Guarded} fixture @returns {Promise<readonly [Outcome, Outcome]>} */
const showAndCheck = async (fixture) => [
  await outcomeOf(fixture, ["node", "update", "show"]),
  await outcomeOf(fixture, ["node", "update", "check"]),
];

/**
 * `show`, `check` and `status` on `content`, each a step named for its
 * command then `about`.
 * @param {Guarded} fixture @param {State} content @param {string} about
 * @returns {Promise<ReadonlyArray<Step>>}
 */
const readersOn = async (fixture, content, about) => {
  await writeState(stateFileOf(fixture), content);
  return inTurn(READERS, async (command) => [
    {
      name: `${command} ${about}`,
      outcome: await outcomeOf(fixture, ["node", "update", command]),
    },
  ]);
};

/**
 * `each` on every item in turn, never two at once, its steps in order.
 * @template T @param {ReadonlyArray<T>} items
 * @param {(item: T) => Promise<ReadonlyArray<Step>>} each
 * @returns {Promise<ReadonlyArray<Step>>}
 */
const inTurn = (items, each) =>
  items.reduce(
    async (earlier, item) => [...(await earlier), ...(await each(item))],
    Promise.resolve(/** @type {ReadonlyArray<Step>} */ ([])),
  );

/**
 * `show`, `check` and `status` on every time at each bound, then on each
 * time one millisecond past its bound.
 * @param {Guarded} fixture @returns {Promise<ReadonlyArray<Step>>}
 */
const boundSteps = async (fixture) => [
  ...(await inTurn([0, LAST_CHECK_TIME], (time) =>
    readersOn(fixture, everyTimeAt(time), `with every time at ${String(time)}`),
  )),
  ...(await inTurn(FIELDS, ([field, set]) =>
    inTurn(OUT_OF_RANGE, ([time, base]) => {
      const content = everyTimeAt(base);
      set(content, time);
      return readersOn(fixture, content, `with ${field} at ${String(time)}`);
    }),
  )),
];

/**
 * The story's steps on a running Node, in turn.
 * @param {Guarded} fixture @returns {Promise<ReadonlyArray<Step>>}
 */
export const steps = async (fixture) => {
  const state = stateFileOf(fixture);
  await writeState(state, checkedAtOnly(LAST_CHECK_TIME));
  const [shown, checked] = await showAndCheck(fixture);
  await writeState(state, checkedAtOnly(FAR_CHECK_TIME));
  const [farShow, farCheck] = await showAndCheck(fixture);
  const bounds = await boundSteps(fixture);
  await writeState(state, checkedAtOnly(LAST_CHECK_TIME));
  const policy = ["node", "update", "policy", "set"];
  const read = ["--expected-revision", "0"];
  const set = await outcomeOf(fixture, [...policy, "manual", ...read]);
  const stale = await outcomeOf(fixture, [...policy, "notify", ...read]);
  return [
    { name: "show on a valid state", outcome: shown },
    { name: "check on a valid state", outcome: checked },
    { name: "show with a check time past year 9999", outcome: farShow },
    { name: "check with a check time past year 9999", outcome: farCheck },
    ...bounds,
    { name: "policy set at the revision read", outcome: set },
    { name: "policy set at that revision, now stale", outcome: stale },
  ];
};

/**
 * One run: the steps on a fresh fixture's Node, then the verifier over
 * their record.
 * @param {Options["product"]} product
 */
const once = async (product) => {
  const fixture = await sandboxFixture(product);
  try {
    const began = Date.now();
    await startDocumented(fixture);
    const record = join(fixture.root, `${STORY}-run.json`);
    await writeFile(record, JSON.stringify({ steps: await steps(fixture) }));
    await runVerifier(fixture, STORY, { ["MAIA_BENCH_EXPECTED"]: record });
    return { ms: Date.now() - began, settings: [] };
  } finally {
    await tearDown(fixture);
  }
};

/** The updater-state story's measure: each run its steps and its verifier. */
export const updaterState = verifiedRuns(
  {
    note: "the Node's updater state and policy commands against a corrupt state file and a stale revision",
    series: STORY,
    story: STORY,
  },
  once,
);
