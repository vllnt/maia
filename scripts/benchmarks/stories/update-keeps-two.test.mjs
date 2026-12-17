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
 * The update-keeps-two verifier on what published canaries did and
 * answered, recorded once: `after`, a canary with the clean-up of installed
 * versions, which must pass, and `before`, the canary before it, which must
 * fail. Each case changes one recorded value, or the home's `versions/`,
 * and must fail the verifier for its own reason.
 *
 * @typedef {Readonly<{ body: unknown; status?: number }>} Reply
 * @typedef {Array<[string, Reply]>} World
 * @typedef {{ failed?: unknown[]; kept?: unknown[]; removed?: unknown[]; skipped?: string }} Pruned
 * @typedef {Record<string, unknown> & { pruned?: Pruned }} Result
 * @typedef {{ arguments: string[]; result: Result }} Step
 * @typedef {{ middle: string; oldest: string; target: string }} Releases
 * @typedef {{ releases: Releases; steps: Step[] }} Run
 * @typedef {{ record: Run; world: World }} Recording
 * @typedef {Readonly<{ from?: "after" | "before"; held?: (releases: Releases) => string[]; record?: boolean; run?: (run: Run) => void; world?: (world: World) => void }>} Change one case's change to the recording
 */

const here = dirname(fileURLToPath(import.meta.url));
const verifier = join(here, "verifiers/update-keeps-two.mjs");
const fake = join(here, "../../fixtures/bench-stories/fake-maia.sh");
/** @type {{ after: Recording; before: Recording }} */
const recorded = JSON.parse(
  readFileSync(
    join(here, "../../fixtures/bench-stories/update-keeps-two.json"),
    "utf8",
  ),
);
const scratch = mkdtempSync(join(tmpdir(), "maia-update-keeps-two-"));
test.after(() => {
  rmSync(scratch, { force: true, recursive: true });
});
const cli = join(scratch, "maia");
writeFileSync(cli, `#!/bin/sh\nexec /bin/sh "${fake}" "$@"\n`, {
  mode: 0o755,
});

/** The step at `index` of the run, which a case changes in place. @param {Run} run @param {number} index */
const stepOf = (run, index) => /** @type {Step} */ (run.steps[index]);

/** The update's clean-up report, which a case changes in place. @param {Run} run */
const updatePruned = (run) =>
  /** @type {Pruned} */ (stepOf(run, 3).result.pruned);

/** The selection `release status` read, which a case changes in place. @param {Run} run */
const selectedOf = (run) =>
  /** @type {Record<string, unknown>} */ (stepOf(run, 4).result.selected);

/** Writes the fake CLI's replies for `world` into `replies`. @param {string} replies @param {World} world */
const writeReplies = (replies, world) => {
  mkdirSync(replies);
  world.forEach(([key, { body, status = 0 }]) => {
    const file = join(replies, key.replaceAll(" ", "_"));
    writeFileSync(`${file}.json`, JSON.stringify(body));
    if (status !== 0) writeFileSync(`${file}.status`, String(status));
  });
};

/** A Maia home whose `versions/` holds a folder for each name in `held`, and none without one. @param {string} home @param {ReadonlyArray<string>} held */
const writeHome = (home, held) => {
  held.forEach((name) => {
    mkdirSync(join(home, "versions", name), { recursive: true });
  });
};

/**
 * The verifier's exit status and reason on a recording, changed first by
 * `change`. The home's `versions/` holds a folder for each version `held`
 * names, by default what `release status` listed before the change.
 * @param {Change} [change]
 */
const verdict = ({ from = "after", held, record = true, run, world } = {}) => {
  const folder = mkdtempSync(join(scratch, "run-"));
  /** @type {Recording} */
  const recording = JSON.parse(JSON.stringify(recorded[from]));
  world?.(recording.world);
  writeReplies(join(folder, "replies"), recording.world);
  const listed = /** @type {string[]} */ (
    stepOf(recording.record, 4).result.installed
  );
  run?.(recording.record);
  const expected = join(folder, "run.json");
  writeFileSync(expected, JSON.stringify(recording.record));
  const home = join(folder, "maia-home");
  writeHome(home, held?.(recording.record.releases) ?? listed);
  const { status, stdout } = runCommand({
    arguments: [verifier],
    command: process.execPath,
    cwd: folder,
    environment: {
      ["FAKE_MAIA_REPLIES"]: join(folder, "replies"),
      ["MAIA_BENCH_CLI"]: cli,
      ["MAIA_HOME"]: home,
      ...(record ? { ["MAIA_BENCH_EXPECTED"]: expected } : {}),
    },
    timeoutMilliseconds: 60_000,
  });
  /** @type {{ reason?: string }} */
  const line = JSON.parse(stdout);
  return { reason: line.reason ?? "", status };
};

/** @type {ReadonlyArray<Readonly<[string, Change, RegExp]>>} */
const MISTAKES = [
  [
    "the canary before the clean-up",
    { from: "before" },
    /release install \S+ reported no clean-up of installed versions/u,
  ],
  [
    "an update that removed nothing",
    {
      held: ({ middle, oldest, target }) => [oldest, middle, target],
      run: (run) => {
        updatePruned(run).removed = [];
      },
    },
    /release update \S+ removed \[\], not \S+ alone/u,
  ],
  [
    "an update that removed the previous release",
    {
      run: (run) => {
        updatePruned(run).removed = [run.releases.oldest];
      },
    },
    /release update \S+ removed \["0\.1\.0-canary\.\d+"\], not/u,
  ],
  [
    "an update that removed the middle and the previous release",
    {
      run: (run) => {
        updatePruned(run).removed = [run.releases.oldest, run.releases.middle];
      },
    },
    /release update \S+ removed .*, not \S+ alone/u,
  ],
  [
    "an update that failed a removal",
    {
      run: (run) => {
        updatePruned(run).failed = [
          { error: "Operation not permitted", version: run.releases.middle },
        ];
      },
    },
    /release update \S+ failed to remove/u,
  ],
  [
    "an update that skipped the clean-up",
    {
      run: (run) => {
        updatePruned(run).skipped =
          "The restore point is incomplete. Nothing was removed.";
      },
    },
    /release update \S+ skipped the clean-up/u,
  ],
  [
    "an update with no clean-up report",
    {
      run: (run) => {
        delete stepOf(run, 3).result.pruned;
      },
    },
    /release update \S+ reported no clean-up/u,
  ],
  [
    "an install of the middle release that removed the selected one",
    {
      run: (run) => {
        /** @type {Pruned} */ (stepOf(run, 2).result.pruned).removed = [
          run.releases.oldest,
        ];
      },
    },
    /release install \S+ removed \["0\.1\.0-canary\.\d+"\]; the selected/u,
  ],
  [
    "an update that applied nothing",
    {
      run: (run) => {
        stepOf(run, 3).result.applied = false;
      },
    },
    /release update \S+ applied false/u,
  ],
  [
    "an update to another release",
    {
      run: (run) => {
        stepOf(run, 3).result.to = run.releases.middle;
      },
    },
    /release update \S+ applied true to "0\.1\.0-canary\.\d+"/u,
  ],
  [
    "a switch to the oldest release that applied nothing",
    {
      run: (run) => {
        stepOf(run, 1).result.applied = false;
      },
    },
    /release use \S+ applied nothing/u,
  ],
  [
    "an install of another release",
    {
      run: (run) => {
        stepOf(run, 2).result.version = run.releases.target;
      },
    },
    /the installs installed/u,
  ],
  [
    "a status listing the middle release",
    {
      held: ({ oldest, target }) => [oldest, target],
      run: (run) => {
        const { middle, oldest, target } = run.releases;
        stepOf(run, 4).result.installed = [oldest, middle, target];
      },
    },
    /release status lists .* installed, not/u,
  ],
  [
    "a status selecting the oldest release",
    {
      run: (run) => {
        selectedOf(run).version = run.releases.oldest;
      },
    },
    /release status selects/u,
  ],
  [
    "a status naming another previous release",
    {
      run: (run) => {
        selectedOf(run).previous = run.releases.middle;
      },
    },
    /release status selects/u,
  ],
  [
    "a home still holding the middle release",
    { held: ({ middle, oldest, target }) => [oldest, middle, target] },
    /versions\/ holds .*, not/u,
  ],
  [
    "a home holding a removal's leftover",
    {
      held: ({ middle, oldest, target }) => [
        oldest,
        target,
        `.removing-${middle}-1a`,
      ],
    },
    /versions\/ holds .*\.removing-/u,
  ],
  [
    "a home that lost the selected release",
    { held: ({ oldest }) => [oldest] },
    /versions\/ holds .*, not/u,
  ],
  [
    "a home with no versions/ folder",
    { held: () => [] },
    /the Maia home has no versions\/ folder/u,
  ],
  [
    "an update to another version than the CLI's",
    {
      world: (world) => {
        const [, reply] =
          /** @type {[string, { body: { result: Result } }]} */ (
            world.find(([key]) => key === "version")
          );
        reply.body.result.version = "0.1.0-canary.999";
      },
    },
    /the update targets \S+, not the CLI's 0\.1\.0-canary\.999/u,
  ],
  [
    "releases out of order",
    {
      run: (run) => {
        const { middle, oldest } = run.releases;
        Object.assign(run.releases, { middle: oldest, oldest: middle });
      },
    },
    /the releases are not three canaries, oldest first/u,
  ],
  [
    "a release that is no canary",
    {
      run: (run) => {
        run.releases.oldest = "0.1.0-nightly.20261027.2";
      },
    },
    /the run names no three canaries/u,
  ],
  [
    "a run that skipped the status",
    {
      run: (run) => {
        run.steps.splice(4, 1);
      },
    },
    /the run ran .*, not/u,
  ],
  [
    "a run that installed the middle release twice",
    {
      run: (run) => {
        run.steps.splice(2, 0, stepOf(run, 2));
      },
    },
    /the run ran .*, not/u,
  ],
  [
    "a step with no result",
    {
      run: (run) => {
        delete (/** @type {Partial<Step>} */ (stepOf(run, 0)).result);
      },
    },
    /release install \S+ recorded no result/u,
  ],
];

void test("passes on what the canary with the clean-up did", () => {
  assert.deepEqual(verdict(), { reason: "", status: 0 });
});

MISTAKES.forEach(([name, change, reason]) => {
  void test(`fails on ${name}`, () => {
    const { reason: said, status } = verdict(change);
    assert.equal(status, 1, said);
    assert.match(said, reason);
  });
});

void test("cannot judge a run with no record", () => {
  assert.equal(verdict({ record: false }).status, 3);
});
