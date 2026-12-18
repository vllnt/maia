import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import { assignShards } from "../lib/test-shards.mjs";

import {
  catalogue,
  coverageOf,
  parseVerifyArguments,
  storyOf,
  summaryOf,
} from "./canary-verify.mjs";
import { decodeKpiResult } from "./kpi-result.mjs";
import { commitOf, valueAt } from "./measure.mjs";

/**
 * Splits a canary run's stories across jobs by their measured seconds, and
 * merges the jobs' output into the one `coverage.json` and `summary.md` an
 * unsharded run writes (docs/contributing/benchmarks.mdx#canary-verification).
 *
 *   node scripts/benchmarks/canary-shards.mjs plan --count <n> [--stories a,b]
 *   node scripts/benchmarks/canary-shards.mjs merge --shards <folder> --out <folder> [--stories a,b]
 *
 * `plan` prints the jobs as JSON for a workflow matrix. `merge` reads each
 * subfolder of `--shards` that holds a `coverage.json`, writes the merged
 * files and the result files into `--out`, prints the summary, and exits 1
 * unless every story passed.
 *
 * @typedef {import("./canary-verify.mjs").Coverage} Coverage
 * @typedef {import("./canary-verify.mjs").CoveredStory} CoveredStory
 * @typedef {import("./canary-verify.mjs").CatalogueStory} CatalogueStory
 * @typedef {import("./canary-verify.mjs").StoryRun} StoryRun
 * @typedef {import("./kpi-result.mjs").Product} Product
 * @typedef {Readonly<{ coverage: Coverage; results: ReadonlyMap<string, unknown> }>} Shard one job's coverage and its result files by name
 * @typedef {Readonly<{ describe: (id: string) => Readonly<{ tags: ReadonlyArray<string>; title: string }>; requested: ReadonlyArray<string>; scripts: string; stories: ReadonlyArray<CatalogueStory> }>} MergeContext the stories the run asked for, in order, and the merging checkout's commit and catalogue
 */

const WEIGHTS = new URL("canary-story-weights.json", import.meta.url);

/**
 * The stories of each job: `count` lists split by seconds, each in the
 * requested order, without an empty one.
 * @param {ReadonlyArray<string>} stories @param {Readonly<Record<string, number>>} weights @param {number} count
 */
export const planShards = (stories, weights, count) =>
  assignShards(stories, weights, count)
    .map((shard) => stories.filter((id) => shard.includes(id)))
    .filter((shard) => shard.length > 0);

/**
 * The workflow matrix of the planned jobs.
 * @param {ReadonlyArray<string>} stories @param {Readonly<Record<string, number>>} weights @param {number} count
 */
export const planMatrix = (stories, weights, count) =>
  planShards(stories, weights, count).map((ids, index, all) => ({
    shard: `${String(index + 1)}/${String(all.length)}`,
    stories: ids.join(","),
  }));

const CHANGED = "a coding agent's configuration changed under the real home: ";

/** A product as one line. @param {Product} product */
const buildOf = ({ commit, versions }) =>
  `@maiaos/cli ${versions.cli} and @maiaos/node ${versions.node} built from ${commit}`;

/**
 * One story's run again, from its coverage entry and its result file.
 * @param {CoveredStory} story @param {ReadonlyMap<string, unknown>} results
 * @returns {StoryRun}
 */
const runOf = (
  { budgets, id, reason, result, seconds, settings, tags, title, verdict },
  results,
) => ({
  budgets,
  changed: reason?.startsWith(CHANGED)
    ? reason.slice(CHANGED.length).split(", ")
    : [],
  id,
  ...(reason === undefined ? {} : { reason }),
  ...(result === undefined
    ? {}
    : { result: decodeKpiResult(results.get(result)) }),
  seconds,
  settings,
  tags,
  title,
  verdict,
});

/**
 * Refuses shards that installed different builds or ran different scripts,
 * or a merge from another commit, naming both values.
 * @param {ReadonlyArray<Shard>} shards @param {string} scripts
 */
const sameRun = (shards, scripts) => {
  const [first] = shards;
  if (first === undefined)
    throw new Error("No shard wrote a coverage.json, so no run to merge.");
  const { product } = first.coverage;
  shards.forEach(({ coverage }) => {
    if (buildOf(coverage.product) !== buildOf(product))
      throw new Error(
        `The shards installed different builds: ${buildOf(product)}, and ${buildOf(coverage.product)}.`,
      );
    if (coverage.scripts !== first.coverage.scripts)
      throw new Error(
        `The shards ran the stories from different commits: ${first.coverage.scripts} and ${coverage.scripts}.`,
      );
  });
  if (scripts !== first.coverage.scripts)
    throw new Error(
      `The merge runs from commit ${scripts}, the shards from ${first.coverage.scripts}.`,
    );
  return first.coverage;
};

/**
 * Each story's entry by id; a story two shards ran, or one the run did not
 * ask for, throws.
 * @param {ReadonlyArray<Shard>} shards @param {ReadonlyArray<string>} requested
 */
const storiesById = (shards, requested) => {
  /** @type {Map<string, Readonly<{ results: ReadonlyMap<string, unknown>; story: CoveredStory }>>} */
  const byId = new Map();
  shards.forEach(({ coverage, results }) => {
    coverage.stories.forEach((story) => {
      if (byId.has(story.id))
        throw new Error(`Two shards ran the story ${story.id}.`);
      if (!requested.includes(story.id))
        throw new Error(
          `A shard ran ${story.id}, which the run did not ask for.`,
        );
      byId.set(story.id, { results, story });
    });
  });
  return byId;
};

/**
 * A requested story no shard reported, counted as blocked.
 * @param {string} id @param {MergeContext["describe"]} describe
 * @returns {StoryRun}
 */
const blockedRun = (id, describe) => ({
  ...describe(id),
  budgets: [],
  changed: [],
  id,
  reason: "its shard wrote no result",
  seconds: 0,
  settings: [],
  verdict: "blocked",
});

/**
 * The run the shards make together: the coverage and summary an unsharded
 * run of the same stories writes, with the stories in the requested order.
 * A story no shard reported counts as blocked.
 * @param {ReadonlyArray<Shard>} shards @param {MergeContext} context
 * @returns {Readonly<{ coverage: Coverage; runs: ReadonlyArray<StoryRun>; summary: string }>}
 */
export const mergeShards = (
  shards,
  { describe, requested, scripts, stories },
) => {
  const { product } = sameRun(shards, scripts);
  const byId = storiesById(shards, requested);
  const runs = requested.map((id) => {
    const found = byId.get(id);
    return found === undefined
      ? blockedRun(id, describe)
      : runOf(found.story, found.results);
  });
  const coverage = coverageOf({
    files: new Map(
      requested.flatMap((id) => {
        const file = byId.get(id)?.story.result;
        return file === undefined ? [] : [/** @type {const} */ ([id, file])];
      }),
    ),
    product,
    runs,
    scripts,
    startedAt:
      shards.map(({ coverage: shard }) => shard.startedAt).toSorted()[0] ?? "",
    stories,
  });
  return { coverage, runs, summary: summaryOf(coverage, runs) };
};

/** @param {string} path */
const json = (path) =>
  /** @type {unknown} */ (JSON.parse(readFileSync(path, "utf8")));

/** The shard folders under `folder`, each with what it wrote. @param {string} folder */
const readShards = (folder) =>
  readdirSync(folder)
    .map((name) => join(folder, name))
    .filter((path) => existsSync(join(path, "coverage.json")))
    .map((path) => {
      const coverage = /** @type {Coverage} */ (
        json(join(path, "coverage.json"))
      );
      const names = coverage.stories.flatMap(({ result }) =>
        result === undefined ? [] : [result],
      );
      return {
        coverage,
        path,
        results: new Map(names.map((name) => [name, json(join(path, name))])),
      };
    });

/** The stories `--stories` asks for, or the default list. @param {ReadonlyArray<string>} argv */
const requestedOf = (argv) =>
  parseVerifyArguments(
    argv.filter(
      (value, index) =>
        value === "--stories" || argv[index - 1] === "--stories",
    ),
  ).stories;

/**
 * Copies each shard's result files and records into `out`, refusing to
 * overwrite one.
 * @param {ReadonlyArray<Shard & Readonly<{ path: string }>>} shards @param {string} out
 */
const copyShards = (shards, out) => {
  mkdirSync(out, { mode: 0o700, recursive: true });
  shards.forEach(({ path, results }) => {
    [...results.keys()].forEach((name) => {
      copyFileSync(join(path, name), join(out, name));
    });
    if (existsSync(join(path, "records")))
      cpSync(join(path, "records"), join(out, "records"), {
        errorOnExist: true,
        force: false,
        recursive: true,
      });
  });
};

/** Merges the shard folders into `out`. @param {ReadonlyArray<string>} argv */
const merge = (argv) => {
  const folder = valueAt(argv, "--shards");
  const out = valueAt(argv, "--out");
  if (folder === undefined || out === undefined)
    throw new Error("merge takes --shards <folder> and --out <folder>");
  const shards = readShards(folder);
  const merged = mergeShards(shards, {
    describe: storyOf,
    requested: requestedOf(argv),
    scripts: commitOf(),
    stories: catalogue(),
  });
  copyShards(shards, out);
  const options = { flag: "wx", mode: 0o600 };
  writeFileSync(
    join(out, "coverage.json"),
    `${JSON.stringify(merged.coverage, undefined, 2)}\n`,
    options,
  );
  writeFileSync(join(out, "summary.md"), merged.summary, options);
  process.stdout.write(merged.summary);
  const { passed, run } = merged.coverage.counts;
  if (passed !== run) process.exitCode = 1;
};

/** Prints the jobs' matrix. @param {ReadonlyArray<string>} argv */
const plan = (argv) => {
  const count = Number(valueAt(argv, "--count"));
  if (!Number.isInteger(count) || count < 1)
    throw new Error("plan takes --count <a whole number of jobs>");
  const stories = requestedOf(argv);
  const weights = /** @type {Record<string, number>} */ (
    json(fileURLToPath(WEIGHTS))
  );
  process.stdout.write(
    `${JSON.stringify(planMatrix(stories, weights, count))}\n`,
  );
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...argv] = process.argv.slice(2);
  if (command === "plan") plan(argv);
  else if (command === "merge") merge(argv);
  else throw new Error("canary-shards.mjs takes plan or merge");
}
