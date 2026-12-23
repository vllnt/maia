import { spawnSync } from "node:child_process";
import console from "node:console";
import { mkdtempSync, rmSync } from "node:fs";
import { arch, cpus, loadavg, platform, tmpdir, totalmem } from "node:os";
import { join, relative } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { runRepositoryGit } from "../../lib/process.mjs";
import { listWorkspacePackages } from "../../quality/change-scope.mjs";
import {
  defaultSuites,
  parseSuites,
  suiteDescriptions,
  suites as allSuites,
} from "../catalog/index.mjs";
import { recordSnapshot, snapshotPath } from "../history/index.mjs";
import {
  decodeSnapshot,
  measurementKey,
  snapshotSchemaVersion,
} from "../snapshot/index.mjs";
import { summarize } from "../statistics/index.mjs";
import { renderSnapshotTable } from "../verdict/index.mjs";

import { coverageMeasurements } from "./checks/coverage.mjs";
import {
  baselineCounts,
  dependencyCounts,
  ledgerCounts,
  testCounts,
} from "./checks/health.mjs";
import {
  isInterruption,
  throwIfInterrupted,
  withInterruptCleanup,
} from "./checks/interrupt.mjs";
import { listsSamples } from "./suites/lists.mjs";
import {
  cliStartSamples,
  developerLoopSamples,
  eventAppendSamples,
  eventPruneSamples,
  holdSamples,
  nodeStartupSamples,
  observationSamples,
  piWorkerStartSamples,
  portLeaseSamples,
  sessionSearchSamples,
} from "./suites/runtime.mjs";
import {
  clientBundleSizes,
  installSize,
  lockfilePackages,
  protocolDeclarationSizes,
  publicPackSizes,
  standaloneSizes,
} from "./suites/size.mjs";
import { nodeIdleSamples, terminalSamples } from "./suites/terminal.mjs";

/**
 * `pnpm metrics`: one snapshot of the current checkout. Exact suites measure
 * once; timing suites repeat (`--runs`) after a discarded warm-up where the
 * first run pays for cold caches. Every subprocess gets a throwaway
 * MAIA_HOME. The snapshot goes to `.artifacts/metrics/<sha>.json`.
 */

/** @typedef {import("../catalog/index.mjs").Suite} Suite */
/** @typedef {import("../snapshot/index.mjs").Measurement} Measurement */
/** @typedef {import("../snapshot/index.mjs").Snapshot} Snapshot */
/** @typedef {import("./suites/runtime.mjs").Sample} Sample */
/** @typedef {Readonly<{ name: string; path: string }>} WorkspacePackage */
/** @typedef {Readonly<{ home: string; quick?: boolean; root: string; workspaces: ReadonlyArray<WorkspacePackage> }>} CollectContext */

/**
 * @typedef {Readonly<
 *   | { exact: (context: CollectContext) => ReadonlyArray<Measurement> }
 *   | { runs: number; sample: (context: CollectContext) => ReadonlyArray<Sample>; warmup: boolean }
 * >} Collector
 */

/** @type {Readonly<Record<Suite, ReadonlyArray<Collector>>>} */
export const suiteCollectors = Object.freeze({
  coverage: [{ exact: coverageMeasurements }],
  dx: [{ runs: 1, sample: developerLoopSamples, warmup: false }],
  health: [
    {
      exact: ({ root, workspaces }) => [
        ...dependencyCounts(root, workspaces),
        ...baselineCounts(root),
        ...ledgerCounts(root, workspaces),
        ...testCounts(root, workspaces),
      ],
    },
  ],
  lab: [],
  lists: [{ runs: 1, sample: listsSamples, warmup: false }],
  node: [
    { runs: 1, sample: nodeStartupSamples, warmup: false },
    { runs: 1, sample: portLeaseSamples, warmup: false },
    { runs: 1, sample: eventAppendSamples, warmup: false },
    { runs: 1, sample: eventPruneSamples, warmup: false },
    { runs: 1, sample: sessionSearchSamples, warmup: false },
    { runs: 1, sample: holdSamples, warmup: false },
    { runs: 3, sample: piWorkerStartSamples, warmup: false },
    { runs: 1, sample: nodeIdleSamples, warmup: false },
  ],
  observation: [{ runs: 1, sample: observationSamples, warmup: false }],
  size: [
    {
      exact: ({ root, workspaces }) => [
        ...standaloneSizes(root),
        ...publicPackSizes(root, workspaces),
        ...clientBundleSizes(root),
        ...protocolDeclarationSizes(root),
        installSize(root),
        lockfilePackages(root),
      ],
    },
  ],
  startup: [{ runs: 10, sample: cliStartSamples, warmup: true }],
  terminal: [{ runs: 1, sample: terminalSamples, warmup: false }],
});

/**
 * Groups repeated samples per metric into measurements whose value is the
 * median; a metric unavailable in any run stays unavailable.
 * @param {ReadonlyArray<Sample>} samples
 * @returns {ReadonlyArray<Measurement>}
 */
export const mergeSamples = (samples) => {
  /** @type {Map<string, ReadonlyArray<Sample>>} */
  const groups = new Map();
  samples.forEach((sample) => {
    const key = measurementKey(sample);
    groups.set(key, [...(groups.get(key) ?? []), sample]);
  });
  return [...groups.values()].flatMap(
    /** @returns {ReadonlyArray<Measurement>} */ (group) => {
      const [first] = group;
      if (first === undefined) return [];
      const missing = group.find((sample) => "status" in sample);
      if (missing !== undefined) return [missing];
      const values = group.flatMap((sample) =>
        "value" in sample ? [sample.value] : [],
      );
      const [head, ...rest] = values;
      if (head === undefined) return [];
      return [
        {
          metric: first.metric,
          ...(first.subject === undefined ? {} : { subject: first.subject }),
          samples: [head, ...rest],
          value: summarize(values).median,
        },
      ];
    },
  );
};

/** @param {Collector} collector @param {number | undefined} runs */
const runCount = (collector, runs) =>
  "runs" in collector ? (runs ?? collector.runs) : 1;

/**
 * Rounds per side in a comparison: Welch's test needs two samples on each
 * side, so a suite that runs once by default runs twice here.
 * @param {Collector} collector @param {number | undefined} runs
 */
const pairRunCount = (collector, runs) =>
  runs ?? Math.max(2, "runs" in collector ? collector.runs : 1);

/**
 * Measures the suites in one checkout.
 * @param {Readonly<{ context: CollectContext; runs?: number; suites: ReadonlyArray<Suite> }>} input
 * @returns {ReadonlyArray<Measurement>}
 */
export const collectMeasurements = ({ context, runs, suites }) =>
  suites.flatMap((suite) =>
    suiteCollectors[suite].flatMap((collector) => {
      if ("exact" in collector) return collector.exact(context);
      if (collector.warmup) collector.sample(context);
      return mergeSamples(
        Array.from({ length: runCount(collector, runs) }, () =>
          collector.sample(context),
        ).flat(),
      );
    }),
  );

/** @typedef {Readonly<{ base: ReadonlyArray<Measurement>; head: ReadonlyArray<Measurement> }>} MeasurementPair */

/**
 * Runs one collector on a base and a head checkout. Timing samples alternate
 * (base then head, then head then base) after a warm-up of each, so drift
 * in machine load falls on both sides.
 * @param {Readonly<{ base: CollectContext; collector: Collector; head: CollectContext; runs?: number }>} input
 * @returns {MeasurementPair}
 */
export const measureInterleaved = ({ base, collector, head, runs }) => {
  if ("exact" in collector) {
    return { base: collector.exact(base), head: collector.exact(head) };
  }
  if (collector.warmup) {
    collector.sample(base);
    collector.sample(head);
  }
  const rounds = Array.from(
    { length: pairRunCount(collector, runs) },
    (_, round) => {
      const [first, second] = round % 2 === 0 ? [base, head] : [head, base];
      const firstSamples = collector.sample(first);
      const secondSamples = collector.sample(second);
      return first === base
        ? { base: firstSamples, head: secondSamples }
        : { base: secondSamples, head: firstSamples };
    },
  );
  return {
    base: mergeSamples(rounds.flatMap((round) => round.base)),
    head: mergeSamples(rounds.flatMap((round) => round.head)),
  };
};

/**
 * Measures a base and a head checkout on this machine.
 * @param {Readonly<{ base: CollectContext; head: CollectContext; runs?: number; suites: ReadonlyArray<Suite> }>} input
 * @returns {MeasurementPair}
 */
export const collectPair = ({ base, head, runs, suites }) => {
  const results = suites
    .flatMap((suite) => suiteCollectors[suite])
    .map((collector) =>
      measureInterleaved({
        base,
        collector,
        head,
        ...(runs === undefined ? {} : { runs }),
      }),
    );
  return {
    base: results.flatMap((result) => result.base),
    head: results.flatMap((result) => result.head),
  };
};

/** @param {string} root */
const sourceOf = (root) => {
  const revision = runRepositoryGit({
    arguments: ["rev-parse", "HEAD"],
    cwd: root,
  });
  if (revision.status !== 0) throw new Error(`${root} is not a Git checkout.`);
  const status = runRepositoryGit({
    arguments: ["status", "--porcelain"],
    cwd: root,
  });
  return {
    dirty: status.stdout.trim() !== "",
    revision: revision.stdout.trim(),
  };
};

/**
 * @param {Readonly<{ measurements: ReadonlyArray<Measurement>; root: string; suites: ReadonlyArray<Suite> }>} input
 * @returns {Snapshot}
 */
export const createSnapshot = ({ measurements, root, suites }) =>
  decodeSnapshot({
    createdAt: new Date().toISOString(),
    environment: {
      arch: arch(),
      ci: process.env.CI === "true",
      cpuCount: cpus().length,
      cpuModel: cpus()[0]?.model ?? "unknown",
      loadAverage: loadavg(),
      memoryBytes: totalmem(),
      node: process.version,
      platform: platform(),
    },
    measurements,
    schema: snapshotSchemaVersion,
    source: sourceOf(root),
    suites,
  });

/** @param {string} root @param {string} home @param {boolean} [quick] @returns {CollectContext} */
export const contextFor = (root, home, quick = false) => ({
  home,
  quick,
  root,
  workspaces: listWorkspacePackages(root, []),
});

/**
 * Runs `work` with a throwaway MAIA_HOME, then deletes it.
 * @template T @param {(home: string) => T} work @returns {T}
 */
export const withThrowawayHome = (work) => {
  const home = mkdtempSync(join(tmpdir(), "maia-metrics-home-"));
  try {
    return withInterruptCleanup(() => work(home));
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
};

/**
 * The packages whose built output the metrics read; Turborepo builds their
 * dependencies too, and skips Desktop.
 */
export const measuredPackages = Object.freeze([
  "@maiaos/agent",
  "@maiaos/cli",
  "@maiaos/node",
  "@maiaos/protocol",
  "@maiaos/sdk",
]);

/** The build command's arguments after `pnpm`. @param {ReadonlyArray<string>} [extra] */
export const buildArguments = (extra = []) => [
  "exec",
  "turbo",
  "run",
  "build",
  ...measuredPackages.map((name) => `--filter=${name}`),
  "--output-logs=errors-only",
  ...extra,
];

/** Builds the measured packages through the Turborepo cache. @param {string} root @param {ReadonlyArray<string>} [extra] */
export const buildCheckout = (root, extra = []) => {
  const result = spawnSync("pnpm", buildArguments(extra), {
    cwd: root,
    stdio: "inherit",
  });
  throwIfInterrupted(result);
  if (result.status !== 0)
    throw new Error(`pnpm exec turbo run build failed in ${root}.`);
};

/** A warning when the machine is too busy for wall time to mean much. */
export const loadNote = () => {
  const [load = 0] = loadavg();
  const count = cpus().length;
  return load > count * 0.7
    ? `Load average ${load.toFixed(1)} on ${String(count)} CPUs: wall-time numbers are noisy; compare them only with pnpm metrics:compare.`
    : "";
};

export const usage = `Usage: pnpm metrics [--suite <names>|all] [--runs <n>] [--build] [--quick]

Suites (default ${defaultSuites.join(",")}; all leaves out terminal):
${allSuites.map((suite) => `  ${suite.padEnd(12)}${suiteDescriptions[suite]}`).join("\n")}

  --quick     terminal suite only: short windows and small outputs, a smoke run under a minute`;

/**
 * `--runs` as `{ runs }`, or nothing when absent.
 * @param {string} [value]
 * @returns {Readonly<{ runs?: number }>}
 */
export const parseRuns = (value) => {
  if (value === undefined) return {};
  const runs = Number(value);
  if (!Number.isSafeInteger(runs) || runs < 1 || runs > 100) {
    throw new Error("--runs must be an integer from 1 to 100.");
  }
  return { runs };
};

/**
 * Measures this checkout and records its snapshot, folded into an earlier
 * snapshot of the same revision; returns this run's measurements.
 * @param {Readonly<{ quick?: boolean; runs?: number; suites: ReadonlyArray<Suite> }>} options
 * @returns {Snapshot}
 */
export const snapshotCheckout = ({ quick = false, runs, suites }) => {
  const measurements = withThrowawayHome((home) =>
    collectMeasurements({
      context: contextFor(repositoryRoot, home, quick),
      ...(runs === undefined ? {} : { runs }),
      suites,
    }),
  );
  const snapshot = createSnapshot({
    measurements,
    root: repositoryRoot,
    suites,
  });
  recordSnapshot(repositoryRoot, snapshot);
  return snapshot;
};

const run = () => {
  const { values } = parseArgs({
    options: {
      build: { type: "boolean" },
      help: { type: "boolean" },
      quick: { type: "boolean" },
      runs: { type: "string" },
      suite: { type: "string" },
    },
    strict: true,
  });
  if (values.help === true) {
    console.info(usage);
    return;
  }
  const suites =
    values.suite === undefined ? defaultSuites : parseSuites(values.suite);
  if (values.build === true) buildCheckout(repositoryRoot);
  const snapshot = snapshotCheckout({
    ...parseRuns(values.runs),
    quick: values.quick === true,
    suites,
  });
  console.info(renderSnapshotTable(snapshot));
  const note = loadNote();
  if (note !== "") console.info(`\n${note}`);
  console.info(
    `\nSnapshot: ${relative(repositoryRoot, snapshotPath(repositoryRoot, snapshot))}`,
  );
};

if (isDirectRun(import.meta.url)) {
  try {
    run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = isInterruption(error) ? 130 : 1;
  }
}
