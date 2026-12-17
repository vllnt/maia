import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): the three
 * releases it picked, the oldest, the middle one and the target, which is
 * the version under test, and each `maia-node` command it ran in a fresh
 * Maia home with that command's JSON result, or the error it failed with.
 * The verifier checks the update removed the middle release alone; that,
 * with the middle release installed again each time, the clean-up kept it
 * while the selected Node.js ran from its tree, while a running process
 * named it and while the restore point named it, removed nothing while the
 * restore point became a symbolic link, and removed it otherwise, after a
 * failed update too. It reads the home's `versions/` itself: it must hold
 * the selected release and the one before it, and nothing else.
 * @typedef {Readonly<Record<string, unknown>>} Result
 * @typedef {Readonly<{ failed?: unknown; kept?: unknown; removed?: unknown; skipped?: unknown }>} Pruned
 * @typedef {Readonly<{ arguments?: ReadonlyArray<string>; error?: unknown; result?: Result }>} Step
 * @typedef {Readonly<{ middle?: unknown; oldest?: unknown; target?: unknown }>} Releases
 * @typedef {Readonly<{ releases?: Releases; steps?: ReadonlyArray<Step> }>} Run
 * @typedef {Readonly<{ middle: string; oldest: string; target: string }>} Picked the three releases, checked
 */

const PROFILE = "default";
const CANARY = /^\d+\.\d+\.\d+-canary\.[1-9]\d*$/u;
/** The build of a canary no registry publishes, which the failed update names. */
const UNPUBLISHED_BUILD = "999999";
/** The step of the update that fails, which records an error and no result. */
const FAILED_STEP = 10;

/** The runner's record. @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined) unsupported("the runner recorded no commands");
  const run = /** @type {Run} */ (JSON.parse(readFileSync(path, "utf8")));
  return run;
};

/** A value as JSON text, for a reason. @param {unknown} value */
const shown = (value) => JSON.stringify(value) ?? "nothing";

/**
 * The three releases: distinct canaries, oldest first, and the target is
 * the version the CLI under test reports.
 * @param {Releases | undefined} releases
 */
const releasesOf = (releases) => {
  const { middle, oldest, target } = releases ?? {};
  const all = [oldest, middle, target];
  expect(
    all.every((each) => typeof each === "string" && CANARY.test(each)),
    `the run names no three canaries: ${shown(releases)}`,
  );
  const names = /** @type {string[]} */ (all);
  const builds = names.map((each) => Number(each.split(".").at(-1)));
  expect(
    builds.every(
      (build, index) => index === 0 || build > (builds[index - 1] ?? 0),
    ),
    `the releases are not three canaries, oldest first: ${names.join(", ")}`,
  );
  const cli = read("version").version;
  expect(
    target === cli,
    `the update targets ${String(target)}, not the CLI's ${cli}`,
  );
  const [first, second, third] = names;
  return {
    middle: String(second),
    oldest: String(first),
    target: String(third),
  };
};

/** `release use <version>` on the story's profile. @param {string} version */
const use = (version) => [
  "release",
  "use",
  version,
  "--profile",
  PROFILE,
  "--yes",
];

/** `release install <version>`. @param {string} version */
const install = (version) => ["release", "install", version];

/**
 * The commands, in order, as the runner must have run them: the update,
 * then the middle release installed again before each kept state (a
 * runtime pinned in its tree, a running process, the restore point), the
 * failed update and the last clean-up.
 * @param {Picked} releases
 */
const planned = ({ middle, oldest, target }) => {
  const status = ["release", "status"];
  const unpublished = target.replace(/\d+$/u, UNPUBLISHED_BUILD);
  return [
    install(oldest),
    use(oldest),
    install(middle),
    ["release", "update", target, "--profile", PROFILE, "--yes"],
    status,
    install(middle),
    use(oldest),
    use(target),
    install(middle),
    install(target),
    ["release", "update", unpublished, "--profile", PROFILE, "--yes"],
    status,
    install(middle),
    install(target),
    install(target),
    install(target),
    status,
  ];
};

/**
 * The result of each planned command, which the record must hold in order
 * and once each; the failed update records an error instead, and an empty
 * one for the update's step. @param {Run} run @param {Picked} releases
 * @returns {Result[]}
 */
const resultsOf = (run, releases) => {
  const plan = planned(releases).map((each) => each.join(" "));
  const steps = run.steps ?? [];
  const ran = steps.map((step) => (step.arguments ?? []).join(" "));
  expect(
    shown(ran) === shown(plan),
    `the run ran ${shown(ran)}, not ${shown(plan)}`,
  );
  return steps.map((step, index) => {
    if (index === FAILED_STEP) {
      expect(
        typeof step.error === "string" && step.error !== "",
        `${String(plan[index])} did not fail: it recorded ${shown(step.result)}`,
      );
      return {};
    }
    expect(
      typeof step.result === "object" && step.result !== null,
      `${String(plan[index])} recorded no result`,
    );
    return /** @type {Result} */ (step.result);
  });
};

/** The clean-up report of a result, which it must have. @param {Result} result @param {string} command @returns {Pruned} */
const prunedOf = (result, command) => {
  const pruned = result.pruned;
  expect(
    typeof pruned === "object" && pruned !== null,
    `${command} reported no clean-up of installed versions`,
  );
  const report = /** @type {Pruned} */ (pruned);
  expect(
    report.skipped === undefined,
    `${command} skipped the clean-up: ${String(report.skipped)}`,
  );
  expect(
    shown(report.failed) === "[]",
    `${command} failed to remove ${shown(report.failed)}`,
  );
  return report;
};

/**
 * Each command did its job: the two installs installed their
 * release, the first one removed nothing, the switch and the update
 * applied, and the update removed the middle release alone.
 * @param {Result[]} results @param {Picked} releases
 */
const checkCommands = (results, { middle, oldest, target }) => {
  const [install, use, again, update] = results;
  expect(
    install?.version === oldest && again?.version === middle,
    `the installs installed ${shown(install?.version)} and ${shown(again?.version)}, not ${oldest} and ${middle}`,
  );
  expect(use?.applied === true, `release use ${oldest} applied nothing`);
  const kept = prunedOf(
    /** @type {Result} */ (again),
    `release install ${middle}`,
  );
  expect(
    shown(kept.removed) === "[]",
    `release install ${middle} removed ${shown(kept.removed)}; the selected and the newest release stay`,
  );
  expect(
    update?.applied === true && update.to === target,
    `release update ${target} applied ${shown(update?.applied)} to ${shown(update?.to)}`,
  );
  const removed = prunedOf(
    /** @type {Result} */ (update),
    `release update ${target}`,
  );
  expect(
    shown(removed.removed) === shown([middle]),
    `release update ${target} removed ${shown(removed.removed)}, not ${middle} alone`,
  );
};

/**
 * A `release status`: it lists the target, selected, and the oldest
 * release, its previous one, alone.
 * @param {Result | undefined} status @param {Picked} releases @param {string} when
 */
const checkStatus = (status, { oldest, target }, when) => {
  const kept = shown([oldest, target].toSorted());
  const installed = Array.isArray(status?.installed)
    ? status.installed.toSorted()
    : status?.installed;
  expect(
    shown(installed) === kept,
    `release status ${when} lists ${shown(status?.installed)} installed, not ${kept}`,
  );
  const selected = /** @type {Result | undefined} */ (status?.selected);
  expect(
    selected?.version === target && selected.previous === oldest,
    `release status ${when} selects ${shown(selected)}, not ${target} with ${oldest} before it`,
  );
};

/**
 * The home's `versions/` at the end: it holds the target and the oldest
 * release alone, with no removal's leftover.
 * @param {Picked} releases
 */
const checkHome = ({ oldest, target }) => {
  const kept = shown([oldest, target].toSorted());
  const home = environment("MAIA_HOME");
  if (home === undefined) unsupported("the run names no Maia home");
  const versions = join(home, "versions");
  expect(existsSync(versions), `the Maia home has no versions/ folder`);
  const held = readdirSync(versions).toSorted();
  expect(shown(held) === kept, `versions/ holds ${shown(held)}, not ${kept}`);
};

/**
 * What a command's clean-up removed, which must be `removed`; it ran in
 * full and failed nothing. @param {Result | undefined} result @param {string} command @param {ReadonlyArray<string>} removed
 */
const checkRemoved = (result, command, removed) => {
  const report = prunedOf(/** @type {Result} */ (result ?? {}), command);
  expect(
    shown(report.removed) === shown(removed),
    `${command} removed ${shown(report.removed)}, not ${shown(removed)}`,
  );
};

/**
 * A command's clean-up kept `version` for `reason` and removed nothing.
 * @param {Result | undefined} result @param {string} command @param {Readonly<{ reason: string; version: string }>} kept
 */
const checkKept = (result, command, { reason, version }) => {
  checkRemoved(result, command, []);
  const report = /** @type {Pruned} */ (result?.pruned);
  /** @type {ReadonlyArray<Result>} */
  const held = Array.isArray(report.kept) ? report.kept : [];
  const why = held.find((each) => each.version === version)?.reason;
  expect(
    why === reason,
    `${command} kept ${version} for ${shown(why)}, not "${reason}"`,
  );
};

/**
 * The pinned runtime and the running process: the switch to the oldest
 * release on a Node.js in the middle release's tree kept it, the switch
 * back removed it, and an install while a process named its tree kept it.
 * @param {Result[]} results @param {Picked} releases
 */
const checkInUse = (results, { middle, oldest, target }) => {
  const [installed, pinned, back, again, running] = results.slice(5, 10);
  expect(
    installed?.version === middle && again?.version === middle,
    `the installs before the runtime and the process installed ${shown(installed?.version)} and ${shown(again?.version)}, not ${middle}`,
  );
  expect(
    pinned?.applied === true && back?.applied === true,
    `the switches to ${oldest} and back to ${target} applied ${shown(pinned?.applied)} and ${shown(back?.applied)}`,
  );
  checkKept(pinned, `release use ${oldest} on ${middle}'s Node.js`, {
    reason: "the selected Node.js runs from it",
    version: middle,
  });
  checkRemoved(back, `release use ${target}`, [middle]);
  checkKept(
    running,
    `release install ${target} while a process used ${middle}`,
    {
      reason: "a running process uses it",
      version: middle,
    },
  );
};

/**
 * The restore point: an install while it named an interrupted switch to
 * the middle release kept it; one while it became a symbolic link skipped the
 * clean-up; the last one removed the middle release alone.
 * @param {Result[]} results @param {Picked} releases
 */
const checkRestorePoint = (results, { middle, target }) => {
  const [installed, named, linked, swept] = results.slice(12, 16);
  expect(
    installed?.version === middle,
    `the install before the restore point installed ${shown(installed?.version)}, not ${middle}`,
  );
  checkKept(
    named,
    `release install ${target} while the restore point named ${middle}`,
    {
      reason: "the restore point names it",
      version: middle,
    },
  );
  const report = /** @type {Pruned | undefined} */ (linked?.pruned);
  expect(
    typeof report?.skipped === "string" &&
      report.skipped.includes("symbolic link") &&
      shown(report.removed) === "[]",
    `release install ${target} with a linked restore point skipped ${shown(report?.skipped)} and removed ${shown(report?.removed)}, not nothing`,
  );
  checkRemoved(swept, `release install ${target} at the end`, [middle]);
};

verify(import.meta.url, () => {
  const run = recorded();
  const releases = releasesOf(run.releases);
  const results = resultsOf(run, releases);
  checkCommands(results, releases);
  checkStatus(results[4], releases, "after the update");
  checkInUse(results, releases);
  checkStatus(results[11], releases, "after the failed update");
  checkRestorePoint(results, releases);
  checkStatus(results[16], releases, "at the end");
  checkHome(releases);
});
