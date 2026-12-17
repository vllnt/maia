import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): the three
 * releases it picked, the oldest, the middle one and the target, which is
 * the version under test, and each `maia-node` command it ran in a fresh
 * Maia home with that command's JSON result. The verifier checks the update
 * removed the middle release alone, and reads the home's `versions/` itself:
 * it must hold the selected release and the one before it, and nothing else.
 * @typedef {Readonly<Record<string, unknown>>} Result
 * @typedef {Readonly<{ failed?: unknown; removed?: unknown; skipped?: unknown }>} Pruned
 * @typedef {Readonly<{ arguments?: ReadonlyArray<string>; result?: Result }>} Step
 * @typedef {Readonly<{ middle?: unknown; oldest?: unknown; target?: unknown }>} Releases
 * @typedef {Readonly<{ releases?: Releases; steps?: ReadonlyArray<Step> }>} Run
 * @typedef {Readonly<{ middle: string; oldest: string; target: string }>} Picked the three releases, checked
 */

const PROFILE = "default";
const CANARY = /^\d+\.\d+\.\d+-canary\.[1-9]\d*$/u;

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

/**
 * The commands, in order, as the runner must have run them.
 * @param {Picked} releases
 */
const planned = ({ middle, oldest, target }) => [
  ["release", "install", oldest],
  ["release", "use", oldest, "--profile", PROFILE, "--yes"],
  ["release", "install", middle],
  ["release", "update", target, "--profile", PROFILE, "--yes"],
  ["release", "status"],
];

/**
 * The result of each planned command, which the record must hold in order
 * and once each. @param {Run} run @param {Picked} releases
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
 * `release status` after the update and the home's `versions/`: both hold
 * the target, selected, and the oldest release, its previous one, alone.
 * @param {Result | undefined} status @param {Picked} releases
 */
const checkHome = (status, { oldest, target }) => {
  const kept = shown([oldest, target].toSorted());
  const installed = Array.isArray(status?.installed)
    ? status.installed.toSorted()
    : status?.installed;
  expect(
    shown(installed) === kept,
    `release status lists ${shown(status?.installed)} installed, not ${kept}`,
  );
  const selected = /** @type {Result | undefined} */ (status?.selected);
  expect(
    selected?.version === target && selected.previous === oldest,
    `release status selects ${shown(selected)}, not ${target} with ${oldest} before it`,
  );
  const home = environment("MAIA_HOME");
  if (home === undefined) unsupported("the run names no Maia home");
  const versions = join(home, "versions");
  expect(existsSync(versions), `the Maia home has no versions/ folder`);
  const held = readdirSync(versions).toSorted();
  expect(shown(held) === kept, `versions/ holds ${shown(held)}, not ${kept}`);
};

verify(import.meta.url, () => {
  const run = recorded();
  const releases = releasesOf(run.releases);
  const results = resultsOf(run, releases);
  checkCommands(results, releases);
  checkHome(results[4], releases);
});
