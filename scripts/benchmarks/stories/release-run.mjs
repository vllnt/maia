import { readFileSync } from "node:fs";

import { environment, expect, read, unsupported } from "./verify.mjs";

/**
 * What the release stories' verifiers share: the runner's record
 * (`MAIA_BENCH_EXPECTED`, a JSON file) and the three releases it picked,
 * the oldest, the middle one and the target, which is the version under
 * test.
 * @typedef {Readonly<{ middle?: unknown; oldest?: unknown; target?: unknown }>} Releases
 * @typedef {Readonly<{ middle: string; oldest: string; target: string }>} Picked the three releases, checked
 */

const CANARY = /^\d+\.\d+\.\d+-canary\.[1-9]\d*$/u;

/** The runner's record, which each verifier reads as its own shape. @returns {unknown} */
export const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined) unsupported("the runner recorded no commands");
  /** @type {unknown} */
  const run = JSON.parse(readFileSync(path, "utf8"));
  return run;
};

/** A value as JSON text, for a reason. @param {unknown} value */
export const shown = (value) => JSON.stringify(value) ?? "nothing";

/**
 * The three releases: distinct canaries, oldest first, and the target is
 * the version the CLI under test reports.
 * @param {Releases | undefined} releases @returns {Picked}
 */
export const releasesOf = (releases) => {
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
