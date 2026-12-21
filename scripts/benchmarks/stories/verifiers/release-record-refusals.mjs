import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { recorded, releasesOf, shown } from "../release-run.mjs";
import { environment, expect, unsupported, verify } from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): the three
 * releases it picked, the setup's commands with their results, then each
 * later command with its case, its exit code, its JSON reply and the
 * home's `versions/` after it. The verifier checks the commands ran in
 * order, once each; that the middle release, installed again, stood in
 * `versions/` beside the other two; that each planted restore point and
 * update record made the install's clean-up remove nothing and skip with
 * the words the Node gives that refusal, and made `release status` fail
 * with `release_failed`, exit 70 and those words; and that the control,
 * with the planted files gone, removed the middle release alone. At the
 * end it reads the Maia home (`MAIA_HOME`) itself: its `versions/` must no
 * longer hold the middle release and must match the run's last listing,
 * and the home may hold nothing the run planted.
 * @typedef {Readonly<Record<string, unknown>>} Result
 * @typedef {Readonly<{ failed?: unknown; kept?: unknown; removed?: unknown; skipped?: unknown }>} Pruned
 * @typedef {Readonly<{ error?: Readonly<{ code?: unknown; message?: unknown }>; ok?: unknown; result?: Result & { pruned?: Pruned } }>} Body
 * @typedef {Readonly<{ arguments?: ReadonlyArray<string>; body?: Body; case?: unknown; exit?: unknown; result?: Result; versions?: unknown }>} Step
 * @typedef {Readonly<{ releases?: import("../release-run.mjs").Releases; steps?: ReadonlyArray<Step> }>} Run
 * @typedef {import("../release-run.mjs").Picked} Picked
 */

const PROFILE = "default";

/** What follows the reason of a clean-up that removed nothing (prune.ts, `skipped`). */
const NOTHING_REMOVED = "Nothing was removed.";
/** What `homeFileText` (store.ts) adds to a refused record or restore point. */
const SAFELY =
  "Maia reads only a regular file with one name and never follows a link in its home.";
/** How the Node names the restore point (store.ts, `unreadableRestorePoint` and `restorePointText`). */
const POINT = "The restore point .restore-point";
/** How the Node names an update record (update-record.ts, `recordText`). */
const RECORD = "An update record";
/** The exit code of a release command whose failure no retry fixes (command-line/output/output.ts, `EXIT_SOFTWARE`). */
const EXIT_SOFTWARE = 70;
/** The second name the runner gives the restore point, beside it in the home. */
const POINT_ASIDE = ".restore-point.story";
/** The update record the runner plants, by its path in the home. */
const PLANTED_RECORD = `updates/${"5eed".repeat(8)}.json`;

/**
 * Each planted restore point, in the order the runner plants them, with
 * the words the clean-up must give for it.
 * @type {ReadonlyArray<readonly [string, string]>}
 */
const RESTORE_POINTS = [
  [
    "a restore point another hard link names",
    `${POINT} cannot be read safely: Another hard link names the file. ${SAFELY}`,
  ],
  [
    "a restore point one byte over 64 KiB",
    `${POINT} cannot be read safely: The file is not a regular file of up to 65536 bytes. ${SAFELY}`,
  ],
  ["a restore point naming release= twice", `${POINT} names a release twice.`],
  ["a restore point naming to= twice", `${POINT} names a release twice.`],
  [
    "a restore point spelling a key in capitals",
    `${POINT} spells release= or to= another way.`,
  ],
  [
    "a restore point spelling a key in full-width letters",
    `${POINT} spells release= or to= another way.`,
  ],
  [
    "a restore point with spaces around a key",
    `${POINT} spells release= or to= another way.`,
  ],
  [
    "a restore point ending before its target",
    `${POINT} has text after its end line.`,
  ],
  [
    "a restore point with two end lines",
    `${POINT} has more than one end line.`,
  ],
  [
    "a restore point with a line after its end line",
    `${POINT} has text after its end line.`,
  ],
];

/**
 * Each planted update record, in order, with the words `release status`
 * fails with and the clean-up skips for.
 * @type {ReadonlyArray<readonly [string, string]>}
 */
const UPDATE_RECORDS = [
  [
    "an update record that is a symbolic link",
    `${RECORD} cannot be read safely: The file is a symbolic link. ${SAFELY}`,
  ],
  [
    "an update record another hard link names",
    `${RECORD} cannot be read safely: Another hard link names the file. ${SAFELY}`,
  ],
];

/** `release install <version>`. @param {string} version */
const install = (version) => ["release", "install", version];

/** A step as the plan names it: its command, and its case when it has one. @param {ReadonlyArray<string>} arguments_ @param {unknown} [name] */
const named = (arguments_, name) =>
  name === undefined
    ? arguments_.join(" ")
    : `${arguments_.join(" ")} (${String(name)})`;

/**
 * The commands, in order, as the runner must have run them: the setup, the
 * middle release installed again, an install with each planted restore
 * point, a status and an install with each planted update record, and the
 * control. @param {Picked} releases
 */
const planned = ({ middle, oldest, target }) => [
  named(install(oldest)),
  named(["release", "use", oldest, "--profile", PROFILE, "--yes"]),
  named(install(middle)),
  named(["release", "update", target, "--profile", PROFILE, "--yes"]),
  named(["release", "status"]),
  named(install(middle), "the middle release again"),
  ...RESTORE_POINTS.map(([name]) => named(install(target), name)),
  ...UPDATE_RECORDS.flatMap(([name]) => [
    named(["release", "status"], name),
    named(install(target), name),
  ]),
  named(install(target), "the control"),
];

/** The steps, which must be the planned commands in order, once each. @param {Run} run @param {Picked} releases */
const stepsOf = (run, releases) => {
  const plan = planned(releases);
  const steps = run.steps ?? [];
  const ran = steps.map((step) => named(step.arguments ?? [], step.case));
  expect(
    shown(ran) === shown(plan),
    `the run ran ${shown(ran)}, not ${shown(plan)}`,
  );
  return steps;
};

/**
 * The home's `versions/` after `step`, which must be `held`.
 * @param {Step | undefined} step @param {ReadonlyArray<string>} held @param {string} what
 */
const checkVersions = (step, held, what) => {
  expect(
    shown(step?.versions) === shown(held.toSorted()),
    `versions/ held ${shown(step?.versions)} after ${what}, not ${shown(held.toSorted())}`,
  );
};

/**
 * An install whose clean-up refused a planted file: it succeeded, removed
 * and failed nothing, skipped with `words` and left all three releases.
 * @param {Step | undefined} step @param {string} words @param {Picked} releases
 */
const checkRefusedInstall = (step, words, { middle, oldest, target }) => {
  const what = `release install ${target} with ${String(step?.case)}`;
  expect(
    step?.exit === 0 && step.body?.ok === true,
    `${what} exited ${shown(step?.exit)}, not 0 with its clean-up's report`,
  );
  const pruned = step?.body?.result?.pruned;
  expect(
    shown(pruned?.removed) === "[]" && shown(pruned?.failed) === "[]",
    `${what} removed ${shown(pruned?.removed)} and failed ${shown(pruned?.failed)}; a refused file removes nothing`,
  );
  const skipped = `${words} ${NOTHING_REMOVED}`;
  expect(
    pruned?.skipped === skipped,
    `${what} skipped ${shown(pruned?.skipped)}, not "${skipped}"`,
  );
  checkVersions(step, [oldest, middle, target], what);
};

/**
 * A `release status` that read a planted update record: it failed with
 * `release_failed`, exit 70 and `words`, and left all three releases.
 * @param {Step | undefined} step @param {string} words @param {Picked} releases
 */
const checkFailedStatus = (step, words, { middle, oldest, target }) => {
  const what = `release status with ${String(step?.case)}`;
  expect(
    step?.exit === EXIT_SOFTWARE && step.body?.ok === false,
    `${what} exited ${shown(step?.exit)}, not ${String(EXIT_SOFTWARE)}`,
  );
  expect(
    step?.body?.error?.code === "release_failed",
    `${what} failed with ${shown(step?.body?.error?.code)}, not "release_failed"`,
  );
  expect(
    step?.body?.error?.message === words,
    `${what} said ${shown(step?.body?.error?.message)}, not "${words}"`,
  );
  checkVersions(step, [oldest, middle, target], what);
};

/**
 * The middle release, installed again before the cases: it installed it,
 * so `versions/` held all three.
 * @param {Step | undefined} step @param {Picked} releases
 */
const checkAgain = (step, { middle, oldest, target }) => {
  expect(
    step?.exit === 0 && step.body?.result?.version === middle,
    `release install ${middle} again exited ${shown(step?.exit)} and installed ${shown(step?.body?.result?.version)}, not ${middle}`,
  );
  checkVersions(step, [oldest, middle, target], `release install ${middle}`);
};

/**
 * The control, with the planted files gone and the last switch's restore
 * point back: its clean-up ran in full and removed the middle release alone.
 * @param {Step | undefined} step @param {Picked} releases
 */
const checkControl = (step, { middle, oldest, target }) => {
  const what = `release install ${target} with the planted files gone`;
  const pruned = step?.body?.result?.pruned;
  expect(
    step?.exit === 0 &&
      pruned?.skipped === undefined &&
      shown(pruned?.failed) === "[]" &&
      shown(pruned?.removed) === shown([middle]),
    `${what} exited ${shown(step?.exit)}, removed ${shown(pruned?.removed)}, failed ${shown(pruned?.failed)} and skipped ${shown(pruned?.skipped)}, not removed ${middle} alone`,
  );
  checkVersions(step, [oldest, target], what);
};

/** What the home holds at `path`, never following a link, or nothing. @param {string} path */
const entryAt = (path) => lstatSync(path, { throwIfNoEntry: false });

/** What the run planted and left in `home`: the restore point's other name, a second link to it, or the planted update record. @param {string} home */
const leftoversIn = (home) => [
  ...[POINT_ASIDE, PLANTED_RECORD].filter(
    (name) => entryAt(join(home, name)) !== undefined,
  ),
  ...((entryAt(join(home, ".restore-point"))?.nlink ?? 1) > 1
    ? [".restore-point with another hard link"]
    : []),
];

/**
 * The Maia home at the end, read here and not from the record: `versions/`
 * no longer holds the middle release and matches the run's last listing,
 * and the home holds nothing the run planted.
 * @param {ReadonlyArray<Step>} steps @param {Picked} releases
 */
const checkHome = (steps, { middle }) => {
  const home = environment("MAIA_HOME");
  if (home === undefined) unsupported("the run names no Maia home");
  const versions = join(home, "versions");
  const held = existsSync(versions) ? readdirSync(versions).toSorted() : [];
  expect(
    !held.includes(middle),
    `the home's versions/ still holds ${middle}: ${shown(held)}`,
  );
  const last = steps.at(-1)?.versions;
  expect(
    shown(held) === shown(last),
    `the home's versions/ holds ${shown(held)}, not ${shown(last)} as the run last listed it`,
  );
  const left = leftoversIn(home);
  expect(
    left.length === 0,
    `the home still holds what the run planted: ${left.join(", ")}`,
  );
};

verify(import.meta.url, () => {
  const run = /** @type {Run} */ (recorded());
  const releases = releasesOf(run.releases);
  const steps = stepsOf(run, releases);
  checkAgain(steps[5], releases);
  RESTORE_POINTS.forEach(([, words], index) => {
    checkRefusedInstall(steps[6 + index], words, releases);
  });
  UPDATE_RECORDS.forEach(([, words], index) => {
    const at = 6 + RESTORE_POINTS.length + 2 * index;
    checkFailedStatus(steps[at], words, releases);
    checkRefusedInstall(steps[at + 1], words, releases);
  });
  checkControl(steps.at(-1), releases);
  checkHome(steps, releases);
});
