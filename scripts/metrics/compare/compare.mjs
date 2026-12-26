import console from "node:console";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { acceptingDescription } from "../../lib/github/api.mjs";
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
  baseCacheDirectory,
  baseCacheKey,
  metricsDirectory,
  readCachedBase,
  readSnapshot,
  recordSnapshot,
  writeCachedBase,
} from "../history/index.mjs";
import {
  compareSnapshots,
  failingRows,
  readAcceptances,
  readOwnAcceptances,
  renderComparisonMarkdown,
  renderComparisonTable,
  workflowAnnotations,
} from "../verdict/index.mjs";

import {
  baseRuntimeNote,
  commitOtherNodePin,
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
 * - `--base` with the size and health suites alone: the base cache
 *   (history.mjs) supplies the clean base snapshot an earlier run of the
 *   same key measured, compared like a stored one; a miss measures the base
 *   and keeps it there. Other suites always measure both sides here.
 *
 * It prints a table, writes the comparison next to the snapshots, and exits
 * 1 when a metric fails its policy without a `Metrics-Accepted` trailer. In a
 * pull request's CI run, the last paragraph of its description counts too.
 */

/** @typedef {import("../catalog/index.mjs").Suite} Suite */
/** @typedef {import("../snapshot/index.mjs").Snapshot} Snapshot */
/** @typedef {import("../verdict/verdict.mjs").ComparisonRow} ComparisonRow */
/** @typedef {import("../verdict/verdict.mjs").ComparisonMode} ComparisonMode */
/**
 * `baseRuntime` says when the base ran under another Node than it pins.
 * @typedef {Readonly<{ base: Snapshot; baseRuntime?: string; head: Snapshot; mode: ComparisonMode; rows: ReadonlyArray<ComparisonRow> }>} Comparison
 */

export const comparisonSchemaVersion = "maia.metrics-comparison/v1";

/** Suites whose collectors read built output. @type {ReadonlySet<Suite>} */
export const builtSuites = new Set([
  "lists",
  "node",
  "observation",
  "size",
  "startup",
  "terminal",
]);

/**
 * The suites whose base may come from the base cache: exact metrics that read
 * the checkout alone. Coverage is exact too, but runs tests, whose outcome
 * can depend on the host.
 * @type {ReadonlySet<Suite>}
 */
export const cachedSuites = new Set(["health", "size"]);

export const usage = `Usage: pnpm metrics:compare [--base <ref> | --snapshot <file>] [--suite <names>|all] [--runs <n>] [--metrics <keys>] [--require <keys>] [--accepted-since <ref>] [--build] [--keep-worktree]

  --base <ref>       build <ref> in a temporary worktree and measure it here (default: merge base with origin/main);
                     size and health alone reuse a clean base snapshot from the clone's base cache
  --snapshot <file>  compare with a stored snapshot instead (CI); timing trends without a verdict
  --suite            suites to measure (default ${defaultSuites.join(",")}; with --snapshot, the snapshot's)
  --runs <n>         samples per timing metric and side (default 10 for startup, 1 otherwise)
  --metrics <keys>   limit the report and the verdict to these metrics, comma separated: an ID, or an ID with [subject]
  --require <keys>   fail unless each of these metrics has a verdict; the report keeps every metric
  --accepted-since   count Metrics-Accepted trailers from the commits after <ref> alone (CI: the change's own commits); fails in a shallow checkout
                     In a pull request's CI run, the last paragraph of its description counts too.
  --build            build this checkout first (--base builds both sides)
  --keep-worktree    keep the base worktree for inspection`;

const judged = new Set([
  "accepted",
  "better",
  "fail",
  "unchanged",
  "warn",
  "worse",
]);

/**
 * The rows of the named metrics: a key matches one measurement, a metric ID
 * every subject of it. Every key must select a row, and every selected row
 * must carry a verdict (not new, removed, unavailable or not comparable), so
 * a mistyped key or a baseline that cannot judge a metric cannot pass.
 * @param {ReadonlyArray<ComparisonRow>} rows @param {string} selection
 * @param {string} [option] the option that named them, for the error
 * @returns {ReadonlyArray<ComparisonRow>}
 */
export const selectRows = (rows, selection, option = "--metrics") => {
  const keys = selection.split(",").map((key) => key.trim());
  const unmatched = keys.filter(
    (key) => !rows.some((row) => row.key === key || row.metric === key),
  );
  if (unmatched.length > 0) {
    throw new Error(`${option} matches no metric: ${unmatched.join(", ")}.`);
  }
  const selected = rows.filter(
    ({ key, metric }) => keys.includes(key) || keys.includes(metric),
  );
  const unjudged = selected.filter(({ verdict }) => !judged.has(verdict));
  if (unjudged.length > 0) {
    throw new Error(
      `${option} needs a verdict for each metric; none for ${unjudged.map(({ key, verdict }) => `${key} (${verdict})`).join(", ")}.`,
    );
  }
  return selected;
};

/** @param {Comparison} comparison @param {string} root */
const writeComparison = ({ base, baseRuntime, head, mode, rows }, root) => {
  const name = `compare-${base.source.revision.slice(0, 12)}-${head.source.revision.slice(0, 12)}.json`;
  const path = join(root, metricsDirectory, name);
  mkdirSync(join(root, metricsDirectory), { recursive: true });
  const document = {
    base: {
      revision: base.source.revision,
      ...(baseRuntime === undefined ? {} : { runtime: baseRuntime }),
    },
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
const reportToGitHub = (
  { base, baseRuntime, head, mode, rows },
  environment,
) => {
  const summary = environment.GITHUB_STEP_SUMMARY ?? "";
  if (summary !== "") {
    const context = {
      base: base.source.revision,
      head: head.source.revision,
      mode,
    };
    appendFileSync(summary, renderComparisonMarkdown(rows, context));
    if (baseRuntime !== undefined)
      appendFileSync(summary, `\nBase: ${baseRuntime}.\n`);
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
  if (comparison.baseRuntime !== undefined)
    console.info(`\nBase: ${comparison.baseRuntime}.`);
  reportToGitHub(comparison, environment);
  const note = loadNote();
  if (note !== "") console.info(`\n${note}`);
  console.info(`\nComparison: ${relative(root, path)}`);
  const failing = failingRows(comparison.rows);
  if (failing.length === 0) return 0;
  console.error(
    `\n${String(failing.length)} metric(s) failed: ${failing.map(({ key }) => key).join(", ")}. Fix them, or accept each with a "Metrics-Accepted: <metric> <reason>" commit trailer or line in the last paragraph of the pull request description (docs/contributing/benchmarks.mdx).`,
  );
  return 1;
};

const revisionName = /^([0-9a-f]{40})\.json$/u;

/**
 * A stored snapshot named for a commit must hold that commit's clean
 * measurement, so a renamed or half-built file cannot stand in for it.
 * @param {string} path @param {Snapshot} snapshot
 */
export const assertSnapshotMatchesName = (path, snapshot) => {
  const named = revisionName.exec(basename(path))?.[1];
  if (named !== undefined && named !== snapshot.source.revision) {
    throw new Error(
      `${path} holds a snapshot of ${snapshot.source.revision}, not ${named}.`,
    );
  }
  if (snapshot.source.dirty) {
    throw new Error(`${path} holds a snapshot of a dirty checkout.`);
  }
};

/** @typedef {Readonly<{ acceptedSince?: string; description: string }>} Acceptance */

/**
 * The acceptances of a comparison with `base`, or of the commits after
 * `acceptedSince` alone, plus the last paragraph of the description.
 * @param {string} base @param {Acceptance} acceptance
 */
const acceptancesFor = (base, { acceptedSince, description }) =>
  acceptedSince === undefined
    ? readAcceptances(repositoryRoot, base, description)
    : readOwnAcceptances(repositoryRoot, acceptedSince, description);

/**
 * Measures this checkout and compares it with a stored base snapshot.
 * @param {Snapshot} base
 * @param {Acceptance & Readonly<{ runs?: number; suites: ReadonlyArray<Suite> }>} options
 * @returns {Comparison}
 */
const compareWithStored = (base, { runs, suites, ...acceptance }) => {
  const head = snapshotCheckout({
    ...(runs === undefined ? {} : { runs }),
    suites,
  });
  const acceptances = acceptancesFor(base.source.revision, acceptance);
  const rows = compareSnapshots({ acceptances, base, head, mode: "stored" });
  return { base, head, mode: "stored", rows };
};

/**
 * @param {Acceptance & Readonly<{ build: boolean; runs?: number; snapshot: string; suites?: ReadonlyArray<Suite> }>} options
 * @returns {Comparison}
 */
const compareWithSnapshot = ({ build, snapshot, suites, ...measurement }) => {
  const base = readSnapshot(snapshot);
  assertSnapshotMatchesName(snapshot, base);
  if (build) buildCheckout(repositoryRoot);
  return compareWithStored(base, {
    ...measurement,
    suites: suites ?? base.suites,
  });
};

/**
 * Measures the prepared base worktree and this checkout, interleaved.
 * @param {Acceptance & Readonly<{ baseCommit: string; runs?: number; suites: ReadonlyArray<Suite>; worktree: string }>} input
 * @returns {Comparison}
 */
const measureBoth = ({ baseCommit, runs, suites, worktree, ...acceptance }) => {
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
  const acceptances = acceptancesFor(baseCommit, acceptance);
  const mode = "same-machine";
  const rows = compareSnapshots({ acceptances, base, head, mode });
  return { base, head, mode, rows };
};

/**
 * Prepares the base worktree when a suite needs it built, measures both
 * trees, and notes a base that pins another Node.
 * @param {Acceptance & Readonly<{ baseCommit: string; otherNode: string | undefined; runs?: number; suites: ReadonlyArray<Suite>; worktree: string }>} input
 * @returns {Comparison}
 */
const measureBaseWorktree = ({ otherNode, ...input }) => {
  const { baseCommit, suites, worktree } = input;
  console.info(`Base ${baseCommit.slice(0, 12)} in ${worktree}`);
  // Health reads files alone, so its base is never installed.
  const installed = suites.some((suite) => suite !== "health");
  if (installed) {
    const build = suites.some((suite) => builtSuites.has(suite));
    const cacheDirectory = join(repositoryRoot, ".cache/turbo");
    prepareBaseWorktree(worktree, { build, cacheDirectory });
  }
  const measured = measureBoth(input);
  return otherNode === undefined
    ? measured
    : { ...measured, baseRuntime: baseRuntimeNote(otherNode, installed) };
};

/**
 * The base cache's snapshot of this base and a way to keep a new one: size
 * and health alone, in a clone whose `scripts/` match HEAD. A base that pins
 * another Node (`otherNode`) never comes from the cache or goes into it: a
 * later run would reuse it without the report's note.
 * @param {string} commit @param {ReadonlyArray<Suite>} suites
 * @param {string | undefined} otherNode
 * @returns {Readonly<{ cached?: Snapshot; keep: (base: Snapshot) => boolean }>}
 */
const baseCacheFor = (commit, suites, otherNode) => {
  const directory = baseCacheDirectory(repositoryRoot);
  const key =
    otherNode === undefined && suites.every((suite) => cachedSuites.has(suite))
      ? baseCacheKey(repositoryRoot, commit, suites)
      : undefined;
  if (directory === undefined || key === undefined)
    return { keep: () => false };
  const cached = readCachedBase(directory, key);
  return {
    ...(cached === undefined ? {} : { cached }),
    keep: (base) => writeCachedBase(directory, key, base),
  };
};

/**
 * @param {Acceptance & Readonly<{ base?: string; keepWorktree: boolean; runs?: number; suites: ReadonlyArray<Suite> }>} options
 * @returns {Comparison}
 */
const compareWithBase = ({ base, keepWorktree, ...measurement }) => {
  const { suites } = measurement;
  const baseCommit =
    base === undefined
      ? defaultBase(repositoryRoot)
      : resolveCommit(repositoryRoot, base);
  const build = suites.some((suite) => builtSuites.has(suite));
  if (build) buildCheckout(repositoryRoot);
  const otherNode = commitOtherNodePin(repositoryRoot, baseCommit);
  const { cached, keep } = baseCacheFor(baseCommit, suites, otherNode);
  // --keep-worktree asks for the base checkout, so it measures the base.
  if (cached !== undefined && !keepWorktree) {
    console.info(`Base ${baseCommit.slice(0, 12)} from the base cache`);
    return compareWithStored(cached, measurement);
  }
  const comparison = withBaseWorktree(
    { commit: baseCommit, keep: keepWorktree, root: repositoryRoot },
    (worktree) =>
      measureBaseWorktree({ ...measurement, baseCommit, otherNode, worktree }),
  );
  keep(comparison.base);
  return comparison;
};

/** @param {ReadonlyArray<string>} arguments_ */
const parseOptions = (arguments_) =>
  parseArgs({
    args: [...arguments_],
    options: {
      ["accepted-since"]: { type: "string" },
      base: { type: "string" },
      build: { type: "boolean" },
      help: { type: "boolean" },
      ["keep-worktree"]: { type: "boolean" },
      metrics: { type: "string" },
      require: { type: "string" },
      runs: { type: "string" },
      snapshot: { type: "string" },
      suite: { type: "string" },
    },
    strict: true,
  }).values;

/**
 * @typedef {Readonly<{ ["accepted-since"]?: string; base?: string; build?: boolean; ["keep-worktree"]?: boolean; metrics?: string; require?: string; runs?: string; snapshot?: string; suite?: string }>} Options
 */

/**
 * @param {Options} values @param {string} description
 * @returns {Acceptance}
 */
const acceptanceOf = (values, description) => {
  const acceptedSince = values["accepted-since"];
  return acceptedSince === undefined
    ? { description }
    : { acceptedSince, description };
};

/**
 * @param {Options} values
 * @param {string} description the pull request description, or empty
 * @returns {Comparison}
 */
const compare = (values, description) => {
  if (values.base !== undefined && values.snapshot !== undefined) {
    throw new Error("Pass --base or --snapshot, not both.");
  }
  const runs = parseRuns(values.runs);
  const suites =
    values.suite === undefined ? undefined : parseSuites(values.suite);
  const acceptance = acceptanceOf(values, description);
  const comparison =
    values.snapshot === undefined
      ? compareWithBase({
          ...acceptance,
          ...(values.base === undefined ? {} : { base: values.base }),
          keepWorktree: values["keep-worktree"] === true,
          ...runs,
          suites: suites ?? defaultSuites,
        })
      : compareWithSnapshot({
          ...acceptance,
          build: values.build === true,
          ...runs,
          snapshot: values.snapshot,
          ...(suites === undefined ? {} : { suites }),
        });
  return values.metrics === undefined
    ? comparison
    : { ...comparison, rows: selectRows(comparison.rows, values.metrics) };
};

/**
 * Stores the report first, so a run that `--require` refuses still shows its
 * rows.
 * @param {Options} values @param {string} description
 * @returns {number} the exit code
 */
const reportAndRequire = (values, description) => {
  const comparison = compare(values, description);
  const exitCode = reportComparison(comparison, {
    environment: process.env,
    root: repositoryRoot,
  });
  if (values.require !== undefined) {
    selectRows(comparison.rows, values.require, "--require");
  }
  return exitCode;
};

if (isDirectRun(import.meta.url)) {
  try {
    const values = parseOptions(process.argv.slice(2));
    if (values.help === true) console.info(usage);
    else {
      const description = await acceptingDescription(process.env);
      process.exitCode = reportAndRequire(values, description);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = isInterruption(error) ? 130 : 1;
  }
}
