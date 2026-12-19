import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { changedIn, copied } from "../verifier-cases.mjs";

/**
 * The release-record-refusals verifier's cases. No canary run has recorded
 * this story yet: the record in its fixture
 * (`scripts/fixtures/bench-stories/release-record-refusals.json`) is
 * hand-written, pending a recording, in the shape the runner writes, for
 * 0.1.0-canary.460 with 0.1.0-canary.458 and 0.1.0-canary.459 before it.
 * The setup's results hold the fields a reader needs and no more, as in
 * update-keeps-two's recording; each later reply is the whole reply the
 * Node's source gives, with the words of each refusal taken from that
 * source. Each failure changes one step and must fail the verifier for
 * its own reason. The verifier also reads the Maia home: `writeHome`
 * writes the home such a run leaves, which `environment` names, and each
 * of `homeFailures` changes a copy of it, which
 * `release-record-refusals.test.mjs` runs the verifier on.
 *
 * @typedef {import("../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../verifier-cases.mjs").World} World
 * @typedef {{ failed: unknown[]; kept: unknown[]; removed: string[]; skipped?: string }} Pruned
 * @typedef {{ error?: { code: string; message: string }; ok: boolean; result?: Record<string, unknown> & { pruned?: Pruned; version?: string } }} Body
 * @typedef {{ arguments: string[]; body: Body; case: string; exit: number; versions: string[] }} Outcome
 * @typedef {{ arguments: string[]; result: Record<string, unknown> }} Step
 * @typedef {{ middle: string; oldest: string; target: string }} Releases
 * @typedef {{ releases: Releases; steps: Array<Outcome | Step> }} Run
 */

const recording = /** @type {{ record: Run; world: World }} */ (
  JSON.parse(
    readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../fixtures/bench-stories/release-record-refusals.json",
      ),
      "utf8",
    ),
  )
);

/** The replies the verifier passes on: `maia version`, the target. */
export const world = recording.world;

/** The record the verifier passes on. */
export const record = recording.record;

const { middle, oldest, target } = record.releases;

/** The step at `index` of a run, which a case changes in place. @param {Run} run @param {number} index */
const outcomeAt = (run, index) => /** @type {Outcome} */ (run.steps[index]);

/** The clean-up report of the step at `index`. @param {Run} run @param {number} index */
const prunedAt = (run, index) =>
  /** @type {Pruned} */ (outcomeAt(run, index).body.result?.pruned);

/** The record with `change` applied to a copy. @param {(run: Run) => void} change */
const changed = (change) => {
  const run = copied(record);
  change(run);
  return run;
};

/** A failure of the record alone. @param {RegExp} reason @param {(run: Run) => void} change @returns {Failure} */
const failure = (reason, change) => [reason, [], changed(change)];

/** A pattern for `text` as written. @param {string} text */
const literally = (text) =>
  new RegExp(text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`), "u");

/** The index of each step with a case, and its case. */
const CASED = record.steps.flatMap((step, index) =>
  "case" in step ? [/** @type {const} */ ([index, step.case])] : [],
);
const AGAIN = 5;
const CONTROL = record.steps.length - 1;
/** The installs that ran with a planted file, and the statuses. */
const REFUSED_INSTALLS = CASED.filter(
  ([index]) =>
    index !== AGAIN &&
    index !== CONTROL &&
    outcomeAt(record, index).arguments[1] === "install",
);
const FAILED_STATUSES = CASED.filter(
  ([index]) => outcomeAt(record, index).arguments[1] === "status",
);

/** The skip reason a planted case gives in place of its own: the first other case's words. @param {string} own */
const anotherCause = (own) => {
  const words = REFUSED_INSTALLS.map(
    ([index]) => prunedAt(record, index).skipped,
  );
  return String(words.find((each) => each !== own));
};

/** The step at `index` with the middle release gone from `versions/`. @param {Run} run @param {number} index */
const withoutMiddle = (run, index) => {
  const step = outcomeAt(run, index);
  step.versions = step.versions.filter((version) => version !== middle);
};

/** A step after which `versions/` lost the middle release. @param {number} index @param {string} what @returns {Failure} */
const lostMiddle = (index, what) =>
  failure(
    literally(`versions/ held ["${oldest}","${target}"] after ${what}`),
    (run) => {
      withoutMiddle(run, index);
    },
  );

/** Each change to an install with a planted file that must fail the verifier. @param {readonly [number, string]} cased @returns {Failure[]} */
const refusedInstallFailures = ([index, name]) => {
  const what = `release install ${target} with ${name}`;
  const own = String(prunedAt(record, index).skipped);
  return [
    failure(literally(`${what} removed ["${middle}"]`), (run) => {
      const pruned = prunedAt(run, index);
      pruned.removed = [middle];
      delete pruned.skipped;
      withoutMiddle(run, index);
    }),
    failure(literally(`${what} exited 70, not 0`), (run) => {
      const step = outcomeAt(run, index);
      step.exit = 70;
      step.body = {
        error: { code: "release_refused", message: own },
        ok: false,
      };
    }),
    failure(literally(`${what} skipped nothing, not "${own}"`), (run) => {
      delete prunedAt(run, index).skipped;
    }),
    failure(literally(`${what} skipped "${anotherCause(own)}"`), (run) => {
      prunedAt(run, index).skipped = anotherCause(own);
    }),
    lostMiddle(index, what),
  ];
};

/** The error of the status at `index`, which `change` changes in place. @param {Run} run @param {number} index @param {(error: { code: string; message: string }) => void} change */
const errorChanged = (run, index, change) => {
  const { error } = outcomeAt(run, index).body;
  if (error !== undefined) change(error);
};

/** A status that exited `exit` in place of 70. @param {number} index @param {string} what @param {number} exit @returns {Failure} */
const exitedWith = (index, what, exit) =>
  failure(literally(`${what} exited ${String(exit)}, not 70`), (run) => {
    const step = outcomeAt(run, index);
    step.exit = exit;
    if (exit === 0)
      step.body = {
        ok: true,
        result: { command: "release.status", installed: step.versions },
      };
  });

/** Each change to a status with a planted update record that must fail the verifier. @param {readonly [number, string]} cased @returns {Failure[]} */
const failedStatusFailures = ([index, name]) => {
  const what = `release status with ${name}`;
  const own = String(outcomeAt(record, index).body.error?.message);
  const other =
    FAILED_STATUSES.map(([at]) => at).find((at) => at !== index) ?? index;
  const words = String(outcomeAt(record, other).body.error?.message);
  return [
    exitedWith(index, what, 0),
    exitedWith(index, what, 75),
    failure(
      literally(`${what} failed with "release_refused", not "release_failed"`),
      (run) => {
        errorChanged(run, index, (error) => {
          error.code = "release_refused";
        });
      },
    ),
    failure(literally(`${what} said "${words}", not "${own}"`), (run) => {
      errorChanged(run, index, (error) => {
        error.message = words;
      });
    }),
    lostMiddle(index, what),
  ];
};

/** The first two planted restore points run in each other's place. @param {Run} run */
const swapped = (run) => {
  const [first, second] = [run.steps[6], run.steps[7]];
  if (first !== undefined && second !== undefined)
    run.steps.splice(6, 2, second, first);
};

/** Each change to the steps' order, the setup's reinstall and the control that must fail the verifier. @type {ReadonlyArray<Failure>} */
const runFailures = [
  failure(/^the run ran .*, not /u, (run) => {
    run.steps.splice(8, 1);
  }),
  failure(/^the run ran .*, not /u, (run) => {
    run.steps.splice(8, 0, copied(outcomeAt(run, 8)));
  }),
  failure(/^the run ran .*, not /u, swapped),
  failure(/^the run ran .*, not /u, (run) => {
    run.steps.splice(CONTROL, 1);
  }),
  failure(
    literally(
      `release install ${middle} again exited 0 and installed "${target}", not ${middle}`,
    ),
    (run) => {
      const result = outcomeAt(run, AGAIN).body.result;
      if (result !== undefined) result.version = target;
    },
  ),
  lostMiddle(AGAIN, `release install ${middle}`),
  failure(
    literally(
      `release install ${target} with the planted files gone exited 0, removed [], failed [] and skipped nothing, not removed ${middle} alone`,
    ),
    (run) => {
      prunedAt(run, CONTROL).removed = [];
      const step = outcomeAt(run, CONTROL);
      step.versions = [...step.versions, middle].toSorted();
    },
  ),
  failure(
    /with the planted files gone exited 0, removed \[".*"\], failed \[\] and skipped "Nothing was removed\."/u,
    (run) => {
      prunedAt(run, CONTROL).skipped = "Nothing was removed.";
    },
  ),
  failure(
    literally(
      `versions/ held ${JSON.stringify([oldest, middle, target])} after release install ${target} with the planted files gone`,
    ),
    (run) => {
      const step = outcomeAt(run, CONTROL);
      step.versions = [...step.versions, middle].toSorted();
    },
  ),
];

/** Each change to the releases that must fail the verifier. @type {ReadonlyArray<Failure>} */
const releaseFailures = [
  failure(/^the run names no three canaries/u, (run) => {
    run.releases.middle = "0.1.0-nightly.20261218.1";
  }),
  failure(/^the releases are not three canaries, oldest first/u, (run) => {
    run.releases.oldest = middle;
  }),
  [
    literally(`the update targets ${target}, not the CLI's 0.1.0-canary.999`),
    changedIn(world, "version", (result) => {
      result.version = "0.1.0-canary.999";
    }),
  ],
];

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  ...REFUSED_INSTALLS.flatMap(refusedInstallFailures),
  ...FAILED_STATUSES.flatMap(failedStatusFailures),
  ...runFailures,
  ...releaseFailures,
];

/** The id of the update record the run's own update left. */
const OWN_ID = "a".repeat(32);

/**
 * Writes into `home` what the recorded run leaves: `versions/` with the
 * oldest release and the target, the last switch's own restore point and
 * the update's own record. @param {string} home
 */
export const writeHome = (home) => {
  [oldest, target].forEach((version) => {
    mkdirSync(join(home, "versions", version), { recursive: true });
  });
  mkdirSync(join(home, "updates"));
  writeFileSync(
    join(home, ".restore-point"),
    `databases=0\nrelease=${oldest}\nto=${target}\nstate=/example/state\nend\n`,
  );
  writeFileSync(join(home, "updates", `${OWN_ID}.json`), "{}\n");
};

/** The home the verifier passes on, written once into a scratch folder this process removes when it exits. */
const passingHome = (() => {
  const folder = mkdtempSync(join(tmpdir(), "maia-release-record-refusals-"));
  process.once("exit", () => {
    rmSync(folder, { force: true, recursive: true });
  });
  const home = join(folder, "maia-home");
  writeHome(home);
  return home;
})();

/** The verifier reads the Maia home's `versions/` and leftovers itself. */
export const environment = () => ({ ["MAIA_HOME"]: passingHome });

/** Each change to the home `writeHome` writes that must fail the verifier, with its reason. @type {ReadonlyArray<readonly [RegExp, (home: string) => void]>} */
export const homeFailures = [
  [
    literally(`the home's versions/ still holds ${middle}`),
    (home) => {
      mkdirSync(join(home, "versions", middle));
    },
  ],
  [
    literally(
      `the home's versions/ holds ["${target}"], not ["${oldest}","${target}"] as the run last listed it`,
    ),
    (home) => {
      rmSync(join(home, "versions", oldest), { recursive: true });
    },
  ],
  [
    literally(
      "the home still holds what the run planted: .restore-point.story",
    ),
    (home) => {
      writeFileSync(join(home, ".restore-point.story"), "aside\n");
    },
  ],
  [
    literally(
      "the home still holds what the run planted: .restore-point with another hard link",
    ),
    (home) => {
      linkSync(
        join(home, ".restore-point"),
        join(dirname(home), "restore-point-elsewhere"),
      );
    },
  ],
  [
    literally(
      `the home still holds what the run planted: updates/${"5eed".repeat(8)}.json`,
    ),
    (home) => {
      writeFileSync(join(home, "updates", `${"5eed".repeat(8)}.json`), "{}\n");
    },
  ],
];
