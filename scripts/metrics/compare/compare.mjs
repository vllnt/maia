import console from "node:console";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { defaultSuites, parseSuites } from "../catalog/index.mjs";
import {
  buildCheckout,
  collectPair,
  contextFor,
  createSnapshot,
  isInterruption,
  loadNote,
  parseRuns,
  snapshotCheckout,
  withThrowawayHome,
} from "../collect/index.mjs";
import {
  metricsDirectory,
  readSnapshot,
  recordSnapshot,
} from "../history/index.mjs";
import {
  compareSnapshots,
  failingRows,
  readAcceptances,
  renderComparisonMarkdown,
  renderComparisonTable,
  workflowAnnotations,
} from "../verdict/index.mjs";

import {
  defaultBase,
  prepareBaseWorktree,
  resolveCommit,
  withBaseWorktree,
} from "./worktree.mjs";

/**
 * `pnpm metrics:compare`: this checkout (head) against a base.
 *
 * - `--base <ref>` (default: where HEAD left origin/main): builds the base in
 *   a temporary worktree and measures both here; timing runs interleave.
 * - `--snapshot <file>`: measures head and compares it with a stored
 *   snapshot, as CI does; timing trends and never gets a verdict.
 *
 * It prints a table, writes the comparison next to the snapshots, and exits
 * 1 when a metric fails its policy without a `Metrics-Accepted` trailer.
 */

/** @typedef {import("../catalog/index.mjs").Suite} Suite */
/** @typedef {import("../snapshot/index.mjs").Snapshot} Snapshot */
/** @typedef {import("../verdict/verdict.mjs").ComparisonRow} ComparisonRow */
/** @typedef {import("../verdict/verdict.mjs").ComparisonMode} ComparisonMode */
/**
 * @typedef {Readonly<{ base: Snapshot; head: Snapshot; mode: ComparisonMode; rows: ReadonlyArray<ComparisonRow> }>} Comparison
 */

export const comparisonSchemaVersion = "maia.metrics-comparison/v1";

/** Suites whose collectors read built output. @type {ReadonlySet<Suite>} */
export const builtSuites = new Set([
  "node",
  "observation",
  "size",
  "startup",
  "terminal",
]);

export const usage = `Usage: pnpm metrics:compare [--base <ref> | --snapshot <file>] [--suite <names>|all] [--runs <n>] [--build] [--keep-worktree]

  --base <ref>       build <ref> in a temporary worktree and measure it here (default: merge base with origin/main)
  --snapshot <file>  compare with a stored snapshot instead (CI); timing trends without a verdict
  --suite            suites to measure (default ${defaultSuites.join(",")}; with --snapshot, the snapshot's)
  --runs <n>         samples per timing metric and side (default 10 for startup, 1 otherwise)
  --build            build this checkout first (--base builds both sides)
  --keep-worktree    keep the base worktree for inspection`;

/** @param {Comparison} comparison @param {string} root */
const writeComparison = ({ base, head, mode, rows }, root) => {
  const name = `compare-${base.source.revision.slice(0, 12)}-${head.source.revision.slice(0, 12)}.json`;
  const path = join(root, metricsDirectory, name);
  mkdirSync(join(root, metricsDirectory), { recursive: true });
  const document = {
    base: { revision: base.source.revision },
    head: { dirty: head.source.dirty, revision: head.source.revision },
    mode,
    rows,
    schema: comparisonSchemaVersion,
  };
  writeFileSync(path, `${JSON.stringify(document, undefined, 2)}\n`);
  return path;
};

/**
 * The job summary and annotations GitHub Actions shows for a comparison.
 * @param {Comparison} comparison @param {Readonly<NodeJS.ProcessEnv>} environment
 */
const reportToGitHub = ({ base, head, mode, rows }, environment) => {
  const summary = environment.GITHUB_STEP_SUMMARY ?? "";
  if (summary !== "") {
    const context = {
      base: base.source.revision,
      head: head.source.revision,
      mode,
    };
    appendFileSync(summary, renderComparisonMarkdown(rows, context));
  }
  if (environment.GITHUB_ACTIONS === "true") {
    workflowAnnotations(rows).forEach((line) => {
      console.info(line);
    });
  }
};

/**
 * Prints and stores a comparison under `root`; the exit code is 1 when a
 * metric fails.
 * @param {Comparison} comparison
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; root: string }>} context
 */
export const reportComparison = (comparison, { environment, root }) => {
  const path = writeComparison(comparison, root);
  console.info(renderComparisonTable(comparison.rows));
  reportToGitHub(comparison, environment);
  const note = loadNote();
  if (note !== "") console.info(`\n${note}`);
  console.info(`\nComparison: ${relative(root, path)}`);
  const failing = failingRows(comparison.rows);
  if (failing.length === 0) return 0;
  console.error(
    `\n${String(failing.length)} metric(s) failed: ${failing.map(({ key }) => key).join(", ")}. Fix them, or accept each with a "Metrics-Accepted: <metric> <reason>" commit trailer (docs/benchmarks.md).`,
  );
  return 1;
};

/**
 * @param {Readonly<{ build: boolean; runs?: number; snapshot: string; suites?: ReadonlyArray<Suite> }>} options
 * @returns {Comparison}
 */
const compareWithSnapshot = ({ build, runs, snapshot, suites }) => {
  const base = readSnapshot(snapshot);
  if (build) buildCheckout(repositoryRoot);
  const head = snapshotCheckout({
    ...(runs === undefined ? {} : { runs }),
    suites: suites ?? base.suites,
  });
  const acceptances = readAcceptances(repositoryRoot, base.source.revision);
  const rows = compareSnapshots({ acceptances, base, head, mode: "stored" });
  return { base, head, mode: "stored", rows };
};

/**
 * Measures the prepared base worktree and this checkout, interleaved.
 * @param {Readonly<{ baseCommit: string; runs?: number; suites: ReadonlyArray<Suite>; worktree: string }>} input
 * @returns {Comparison}
 */
const measureBoth = ({ baseCommit, runs, suites, worktree }) => {
  // One home per side, so neither tree reads state the other wrote.
  const pair = withThrowawayHome((baseHome) =>
    withThrowawayHome((headHome) =>
      collectPair({
        base: contextFor(worktree, baseHome),
        head: contextFor(repositoryRoot, headHome),
        ...(runs === undefined ? {} : { runs }),
        suites,
      }),
    ),
  );
  const [base, head] = [
    createSnapshot({ measurements: pair.base, root: worktree, suites }),
    createSnapshot({ measurements: pair.head, root: repositoryRoot, suites }),
  ];
  recordSnapshot(repositoryRoot, base);
  recordSnapshot(repositoryRoot, head);
  const acceptances = readAcceptances(repositoryRoot, baseCommit);
  const mode = "same-machine";
  const rows = compareSnapshots({ acceptances, base, head, mode });
  return { base, head, mode, rows };
};

/**
 * @param {Readonly<{ base?: string; keepWorktree: boolean; runs?: number; suites: ReadonlyArray<Suite> }>} options
 * @returns {Comparison}
 */
const compareWithBase = ({ base, keepWorktree, runs, suites }) => {
  const baseCommit =
    base === undefined
      ? defaultBase(repositoryRoot)
      : resolveCommit(repositoryRoot, base);
  const build = suites.some((suite) => builtSuites.has(suite));
  if (build) buildCheckout(repositoryRoot);
  return withBaseWorktree(
    { commit: baseCommit, keep: keepWorktree, root: repositoryRoot },
    (worktree) => {
      console.info(`Base ${baseCommit.slice(0, 12)} in ${worktree}`);
      if (suites.some((suite) => suite !== "health")) {
        const cacheDirectory = join(repositoryRoot, ".cache/turbo");
        prepareBaseWorktree(worktree, { build, cacheDirectory });
      }
      return measureBoth({
        baseCommit,
        ...(runs === undefined ? {} : { runs }),
        suites,
        worktree,
      });
    },
  );
};

/** @param {ReadonlyArray<string>} arguments_ */
const parseOptions = (arguments_) =>
  parseArgs({
    args: [...arguments_],
    options: {
      base: { type: "string" },
      build: { type: "boolean" },
      help: { type: "boolean" },
      ["keep-worktree"]: { type: "boolean" },
      runs: { type: "string" },
      snapshot: { type: "string" },
      suite: { type: "string" },
    },
    strict: true,
  }).values;

/**
 * @param {Readonly<{ base?: string; build?: boolean; ["keep-worktree"]?: boolean; runs?: string; snapshot?: string; suite?: string }>} values
 * @returns {Comparison}
 */
const compare = (values) => {
  if (values.base !== undefined && values.snapshot !== undefined) {
    throw new Error("Pass --base or --snapshot, not both.");
  }
  const runs = parseRuns(values.runs);
  const suites =
    values.suite === undefined ? undefined : parseSuites(values.suite);
  return values.snapshot === undefined
    ? compareWithBase({
        ...(values.base === undefined ? {} : { base: values.base }),
        keepWorktree: values["keep-worktree"] === true,
        ...runs,
        suites: suites ?? defaultSuites,
      })
    : compareWithSnapshot({
        build: values.build === true,
        ...runs,
        snapshot: values.snapshot,
        ...(suites === undefined ? {} : { suites }),
      });
};

if (isDirectRun(import.meta.url)) {
  try {
    const values = parseOptions(process.argv.slice(2));
    if (values.help === true) console.info(usage);
    else {
      process.exitCode = reportComparison(compare(values), {
        environment: process.env,
        root: repositoryRoot,
      });
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = isInterruption(error) ? 130 : 1;
  }
}
