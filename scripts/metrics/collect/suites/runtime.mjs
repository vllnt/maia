import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";

import { runRepositoryGit } from "../../../lib/process.mjs";
import { throwIfInterrupted } from "../checks/interrupt.mjs";
import { unavailable } from "../checks/measurement.mjs";

/**
 * Wall-time collectors. Each call returns one sample per metric, so the
 * runner can repeat it and interleave a base and a head checkout. The Node
 * benchmarks run through the Node package's own scripts or its Vitest with a
 * file filter; they keep their own budgets and assertions.
 */

/** @typedef {import("../../snapshot/index.mjs").Measurement} Measurement */

/**
 * One observation of one metric, or why there is none.
 * @typedef {Readonly<
 *   | { metric: string; subject?: string; value: number }
 *   | { metric: string; reason: string; status: "unavailable"; subject?: string }
 * >} Sample
 */

/** @typedef {Readonly<{ home: string; root: string }>} RunContext */

const minute = 60_000;

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Runs a process with a throwaway MAIA_HOME and times it.
 * @param {RunContext} context
 * @param {Readonly<{ arguments: ReadonlyArray<string>; command: string; cwd?: string; environment?: Readonly<NodeJS.ProcessEnv>; timeout: number }>} run
 */
export const timed = (context, run) => {
  const started = performance.now();
  const result = spawnSync(run.command, run.arguments, {
    cwd: run.cwd ?? context.root,
    encoding: "utf8",
    env: { ...process.env, ...run.environment, ["MAIA_HOME"]: context.home },
    maxBuffer: 64 * 1024 * 1024,
    timeout: run.timeout,
  });
  throwIfInterrupted(result);
  return {
    milliseconds: performance.now() - started,
    output: `${result.stdout}\n${result.stderr}`,
    status: result.error === undefined ? (result.status ?? 1) : 1,
  };
};

/** The last line that explains a failure, for an unavailable reason. @param {string} output */
export const lastLine = (output) =>
  output
    .split("\n")
    .map((line) => line.trim())
    .findLast((line) => /error|fail|invalid|not found/iu.test(line)) ??
  "no output";

/**
 * JSON objects a benchmark printed on lines of their own.
 * @param {string} output @returns {ReadonlyArray<Record<string, unknown>>}
 */
export const jsonLines = (output) =>
  output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("{") && line.endsWith("}"))
    .flatMap((line) => {
      try {
        /** @type {unknown} */
        const value = JSON.parse(line);
        return isRecord(value) ? [value] : [];
      } catch {
        return [];
      }
    });

/** @param {RunContext} context @returns {ReadonlyArray<Sample>} */
export const cliStartSamples = (context) => {
  const cli = join(context.root, "apps/cli/dist/bin/maia.mjs");
  /** @type {ReadonlyArray<readonly [string, ReadonlyArray<string>]>} */
  const cases = [
    ["cli.start.version.ms", ["--version"]],
    ["cli.start.help.ms", ["help"]],
  ];
  return cases.map(([metric, arguments_]) => {
    if (!existsSync(cli)) {
      return unavailable(
        metric,
        "apps/cli/dist/bin/maia.mjs is missing; run pnpm build, or pass --build",
      );
    }
    const run = timed(context, {
      arguments: [cli, ...arguments_],
      command: process.execPath,
      timeout: 30_000,
    });
    return run.status === 0
      ? { metric, value: run.milliseconds }
      : unavailable(
          metric,
          `maia ${arguments_.join(" ")} failed: ${lastLine(run.output)}`,
        );
  });
};

/**
 * Runs Vitest in the Node package on one scope's tests (`scope` is a path
 * filter such as `src/hold`), narrowed by `name` to the tests whose names
 * match it. A scope outlives file moves inside it.
 * @param {RunContext} context
 * @param {Readonly<{ environment?: Readonly<NodeJS.ProcessEnv>; name?: string; scope: string }>} selection
 */
const nodeVitest = (context, { environment = {}, name, scope }) =>
  timed(context, {
    arguments: [
      join(context.root, "services/node/node_modules/vitest/vitest.mjs"),
      "run",
      "--maxWorkers=1",
      scope,
      ...(name === undefined ? [] : ["--testNamePattern", name]),
    ],
    command: process.execPath,
    cwd: join(context.root, "services/node"),
    environment,
    timeout: 10 * minute,
  });

/**
 * Samples a benchmark's `p95Ms` from the JSON lines it printed.
 * @param {Readonly<{ lines: ReadonlyArray<Record<string, unknown>>; metric: string; output: string; select: (line: Record<string, unknown>) => boolean }>} input
 * @returns {Sample}
 */
const p95Sample = ({ lines, metric, output, select }) => {
  const value = lines.find((line) => select(line))?.p95Ms;
  return typeof value === "number"
    ? { metric, value }
    : unavailable(metric, `the benchmark printed no p95: ${lastLine(output)}`);
};

/** S16: 1,000 lease grant and release cycles on a file database. @param {RunContext} context @returns {ReadonlyArray<Sample>} */
export const portLeaseSamples = (context) => {
  const run = nodeVitest(context, {
    environment: { ["MAIA_NODE_RUN_PORT_LEASE_BENCHMARK"]: "1" },
    name: "port lease acquire latency",
    scope: "src/port-lease",
  });
  return [
    p95Sample({
      lines: jsonLines(run.output),
      metric: "port_lease.acquire.p95.ms",
      output: run.output,
      select: (line) => typeof line.cycles === "number",
    }),
  ];
};

/** D-188: 2,000 appends, one per Session-write transaction, on a file database. @param {RunContext} context @returns {ReadonlyArray<Sample>} */
export const eventAppendSamples = (context) => {
  const run = nodeVitest(context, {
    environment: { ["MAIA_NODE_RUN_EVENT_BENCHMARK"]: "1" },
    name: "event append overhead",
    scope: "src/events",
  });
  const line =
    run.status === 0
      ? jsonLines(run.output).find((entry) => typeof entry.events === "number")
      : undefined;
  /** @type {ReadonlyArray<readonly [string, string]>} */
  const measures = [
    ["events.append.p95.ms", "appendP95Ms"],
    ["events.append.bytes_per_event", "bytesPerEvent"],
    ["events.read.p95.ms", "readP95Ms"],
    ["events.row_overhead.bytes", "rowOverheadBytes"],
  ];
  return measures.map(([metric, field]) => {
    const value = line?.[field];
    return typeof value === "number"
      ? { metric, value }
      : unavailable(
          metric,
          run.status === 0
            ? `the benchmark printed no ${field}: ${lastLine(run.output)}`
            : `the benchmark exited ${String(run.status)}: ${lastLine(run.output)}`,
        );
  });
};

/** THREAD-SEARCH: 5,000 turns over 200 Sessions on a file database, searched cold and warm. @param {RunContext} context @returns {ReadonlyArray<Sample>} */
export const sessionSearchSamples = (context) => {
  const run = nodeVitest(context, {
    environment: { ["MAIA_NODE_RUN_SESSION_SEARCH_BENCHMARK"]: "1" },
    name: "Session search speed",
    scope: "src/session/storage/search",
  });
  const line =
    run.status === 0
      ? jsonLines(run.output).find((entry) => typeof entry.turns === "number")
      : undefined;
  /** @type {ReadonlyArray<readonly [string, string]>} */
  const measures = [
    ["session.search.warm.p95.ms", "warmP95Ms"],
    ["session.search.cold.p95.ms", "coldP95Ms"],
    ["session.search.index.bytes", "indexBytes"],
  ];
  return measures.map(([metric, field]) => {
    const value = line?.[field];
    return typeof value === "number"
      ? { metric, value }
      : unavailable(
          metric,
          run.status === 0
            ? `the benchmark printed no ${field}: ${lastLine(run.output)}`
            : `the benchmark exited ${String(run.status)}: ${lastLine(run.output)}`,
        );
  });
};

/** The largest of the numbers a benchmark line holds at these paths. @param {Record<string, unknown>} line @param {ReadonlyArray<ReadonlyArray<string>>} paths */
const largest = (line, paths) => {
  /** @type {ReadonlyArray<unknown>} */
  const values = paths.map((path) =>
    path.reduce(
      /** @type {(entry: unknown, key: string) => unknown} */
      (entry, key) => (isRecord(entry) ? entry[key] : undefined),
      /** @type {unknown} */ (line),
    ),
  );
  /** @type {ReadonlyArray<number>} */
  const numbers = values.filter((value) => typeof value === "number");
  return numbers.length === values.length ? Math.max(...numbers) : undefined;
};

/** @type {ReadonlyArray<readonly [string, ReadonlyArray<ReadonlyArray<string>>]>} */
const prunePaths = [
  ["events.prune.batch.p99.ms", [["contested", "pruneAndPassive", "p99"]]],
  [
    "events.prune.batch.max.ms",
    [
      ["contested", "pruneAndPassive", "max"],
      ["pinned", "pruneAndPassive", "max"],
    ],
  ],
  [
    "events.prune.truncate.max.ms",
    [
      ["contested", "truncate", "max"],
      ["pinned", "truncateWhilePinned", "max"],
      ["pinned", "releasedTruncate", "max"],
    ],
  ],
  [
    "events.prune.append.p99.ms",
    [["contested", "appends", "overlappingBatches", "p99"]],
  ],
  [
    "events.prune.append.max.ms",
    [
      ["contested", "appends", "overlappingBatches", "max"],
      ["pinned", "appends", "overlappingBatches", "max"],
    ],
  ],
  [
    "events.prune.dispatch.lateness.max.ms",
    [
      ["contested", "appends", "dispatchLateness", "max"],
      ["pinned", "appends", "dispatchLateness", "max"],
    ],
  ],
  [
    "events.prune.batch.cpu.max.ms",
    [
      ["contested", "batchCpuMs", "max"],
      ["pinned", "batchCpuMs", "max"],
    ],
  ],
  [
    "events.prune.loop_delay.max.ms",
    [
      ["contested", "loopDelayMs", "max"],
      ["pinned", "loopDelayMs", "max"],
    ],
  ],
  [
    "events.prune.append.failures",
    [
      ["contested", "appends", "failures"],
      ["pinned", "appends", "failures"],
    ],
  ],
];

/** The opt-in switch, read by name so the root task needs no environment entry. */
const pruneSwitch = "MAIA_NODE_RUN_PRUNE_METRICS";

/** The failure count is the evidence of a failed run, so it stays readable when the others are not. */
const failureMetric = "events.prune.append.failures";

/** @type {(value: unknown) => Record<string, unknown>} */
const record = (value) => (isRecord(value) ? value : {});

/**
 * Why a benchmark line proves nothing, or undefined for a good run: the
 * appends overlapped too few batches, an append failed, the pinned reader did
 * not hold the log, or the release never cleared within the probes.
 * @param {Record<string, unknown> | undefined} line
 * @returns {string | undefined}
 */
export const pruneRunProblem = (line) => {
  if (line === undefined) return "the benchmark printed no line";
  const scenario = (/** @type {string} */ name) => record(line[name]);
  const appends = (/** @type {string} */ name) =>
    record(scenario(name).appends);
  if (
    ["contested", "pinned"].some(
      (name) => appends(name).sufficientOverlap !== true,
    )
  ) {
    return "its appends overlapped too few batches";
  }
  if (["contested", "pinned"].some((name) => appends(name).failures !== 0)) {
    return "an append failed";
  }
  if (scenario("pinned").pinProven !== true) {
    return "the pinned reader did not hold the log";
  }
  return scenario("pinned").releaseCleared === true
    ? undefined
    : "the release never cleared within the probes";
};

/** The environment of a benchmark run: opt-in, stamped with the revision measured, marked when the tree has uncommitted changes. @param {RunContext} context */
const pruneEnvironment = (context) => {
  const git = (/** @type {ReadonlyArray<string>} */ arguments_) =>
    runRepositoryGit({
      arguments: arguments_,
      cwd: context.root,
    }).stdout.trim();
  const dirty = git(["status", "--porcelain"]) === "" ? "" : "+dirty";
  return {
    ["MAIA_NODE_RUN_PRUNE_BENCHMARK"]: "1",
    ["MAIA_NODE_RUN_PRUNE_BENCHMARK_REVISION"]: `${git(["rev-parse", "HEAD"])}${dirty}`,
  };
};

/**
 * EV0e: the retention pruner against a backlog while a separate process
 * appends every 5 ms with the real 1,000 ms busy timeout. Opt-in because a
 * run takes about half a minute: set `MAIA_NODE_RUN_PRUNE_METRICS=1`.
 * @param {RunContext} context @returns {ReadonlyArray<Sample>}
 */
export const eventPruneSamples = (context) => {
  if (process.env[pruneSwitch] !== "1") {
    return prunePaths.map(([metric]) =>
      unavailable(metric, "opt-in: set MAIA_NODE_RUN_PRUNE_METRICS=1"),
    );
  }
  const run = nodeVitest(context, {
    environment: pruneEnvironment(context),
    name: "prunes a backlog",
    scope: "src/events/retention",
  });
  const line =
    run.status === 0
      ? jsonLines(run.output).find((entry) => entry.prune === "events.prune")
      : undefined;
  const problem = pruneRunProblem(line);
  return prunePaths.map(([metric, paths]) => {
    const readable =
      line !== undefined && (problem === undefined || metric === failureMetric);
    const value = readable ? largest(line, paths) : undefined;
    return value === undefined
      ? unavailable(
          metric,
          run.status === 0
            ? `${problem ?? `the benchmark printed no ${metric}`}: ${lastLine(run.output)}`
            : `the benchmark exited ${String(run.status)}: ${lastLine(run.output)}`,
        )
      : { metric, value };
  });
};

/**
 * One cold start of the managed Pi worker, spawn to `initialized`, from the
 * Node package's `benchmark:pi-worker-start` script.
 * @param {RunContext} context @returns {ReadonlyArray<Sample>}
 */
export const piWorkerStartSamples = (context) => {
  const metric = "agent.worker.cold_start.ms";
  const worker = join(
    context.root,
    "packages/agent/dist/managed-worker/main.js",
  );
  if (!existsSync(worker))
    return [
      unavailable(
        metric,
        "packages/agent/dist is missing; run pnpm build, or pass --build",
      ),
    ];
  const { output } = timed(context, {
    arguments: ["run", "benchmark:pi-worker-start"],
    command: "pnpm",
    cwd: join(context.root, "services/node"),
    timeout: 3 * minute,
  });
  const value = jsonLines(output).find((line) => line.metric === metric)?.value;
  return [
    typeof value === "number"
      ? { metric, value }
      : unavailable(
          metric,
          `benchmark:pi-worker-start printed no value: ${lastLine(output)}`,
        ),
  ];
};

/**
 * S20: the hold scope's tests print their admission and fence latencies, in
 * process and over HTTP from the built CLI.
 * @param {RunContext} context @returns {ReadonlyArray<Sample>}
 */
export const holdSamples = (context) => {
  const { output } = nodeVitest(context, { scope: "src/hold" });
  const lines = jsonLines(output);
  /** @type {ReadonlyArray<readonly [string, string]>} */
  const measures = [
    ["hold.admission.p95.ms", "hold_admission_rejection"],
    ["hold.fence.p95.ms", "hold_stop_fence_including_runtime_end"],
    ["hold.admission_http.p95.ms", "hold_admission_rejection_over_http"],
  ];
  return measures.map(([metric, measure]) =>
    p95Sample({
      lines,
      metric,
      output,
      select: (line) => line.measure === measure,
    }),
  );
};

/**
 * A benchmark artifact this run wrote; none when missing or older than the
 * run.
 * @param {string} path @param {number} startedAt
 * @returns {Record<string, unknown>}
 */
export const freshArtifact = (path, startedAt) => {
  if (!existsSync(path) || statSync(path).mtimeMs < startedAt) return {};
  /** @type {unknown} */
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  return isRecord(parsed) ? parsed : {};
};

/** @param {unknown} summary @returns {number | undefined} */
const p95Of = (summary) =>
  isRecord(summary) && typeof summary.p95Ms === "number"
    ? summary.p95Ms
    : Number.NaN;

/** @param {Record<string, unknown>} measurements */
const databasePhase = (measurements) => {
  const phases = Array.isArray(measurements.startupPhases)
    ? measurements.startupPhases
    : [];
  /** @type {unknown} */
  const phase = phases.find(
    (entry) => isRecord(entry) && entry.phase === "database",
  );
  return isRecord(phase) ? p95Of(phase.summary) : Number.NaN;
};

/** @type {ReadonlyArray<readonly [string, (values: Record<string, unknown>) => number | undefined]>} */
const startupMetrics = [
  ["node.start.bootstrap.p95.ms", (values) => p95Of(values.bootstrap)],
  [
    "node.start.readiness.p95.ms",
    (values) => p95Of(values.authenticatedReadiness),
  ],
  ["node.start.database.p95.ms", databasePhase],
  ["node.request.status.p95.ms", (values) => p95Of(values.sdkStatus)],
  ["node.request.cli_status.p95.ms", (values) => p95Of(values.cliStatus)],
];

/**
 * Samples from startup-budget evidence (`node-startup.json`).
 * @param {Record<string, unknown>} evidence @param {string} reason
 * @returns {ReadonlyArray<Sample>}
 */
export const startupEvidenceSamples = (evidence, reason) => {
  const measurements = isRecord(evidence.measurements)
    ? evidence.measurements
    : {};
  return startupMetrics.map(([metric, read]) => {
    const value = read(measurements);
    return value === undefined || Number.isNaN(value)
      ? unavailable(metric, reason)
      : { metric, value };
  });
};

/**
 * The Node startup budget: 30 real starts, then status reads over the SDK
 * and the CLI (`pnpm --filter @maiaos/node test:startup-budget:built`).
 * @param {RunContext} context @returns {ReadonlyArray<Sample>}
 */
export const nodeStartupSamples = (context) => {
  const startedAt = Date.now();
  const run = timed(context, {
    arguments: ["run", "test:startup-budget:built"],
    command: "pnpm",
    cwd: join(context.root, "services/node"),
    timeout: 10 * minute,
  });
  const evidence = freshArtifact(
    join(context.root, ".artifacts/benchmarks/node-startup.json"),
    startedAt,
  );
  return startupEvidenceSamples(
    evidence,
    `test:startup-budget:built wrote no evidence: ${lastLine(run.output)}`,
  );
};

/**
 * The evidence `test:observation-benchmark` writes, one file per role.
 * @typedef {Readonly<Record<"catchUp" | "claude" | "direct" | "idle" | "latency" | "stalled", Record<string, unknown>>>} ObservationEvidence
 */

/**
 * The worst of the given p95 values, or nothing when one is missing.
 * @param {ReadonlyArray<number | undefined>} values
 */
const worstOf = (values) => {
  const numbers = values.filter(
    /** @returns {value is number} */ (value) =>
      typeof value === "number" && !Number.isNaN(value),
  );
  return numbers.length === values.length ? Math.max(...numbers) : undefined;
};

/** @type {ReadonlyArray<readonly [string, (evidence: ObservationEvidence) => unknown]>} */
const observationMetrics = [
  [
    "observation.commit_to_subscriber.p95.ms",
    ({ latency }) => p95Of(latency.latency),
  ],
  [
    "observation.idle_cpu.percent",
    ({ idle }) => (isRecord(idle.idle) ? idle.idle.cpuPercent : undefined),
  ],
  [
    "observation.attach.line.p95.ms",
    ({ claude, direct }) =>
      worstOf(
        [direct, claude].flatMap((lines) => [
          p95Of(lines.one),
          p95Of(lines.hundred),
        ]),
      ),
  ],
  [
    "observation.attach.catch_up.cpu.ms",
    ({ catchUp }) =>
      isRecord(catchUp.catchUp) ? catchUp.catchUp.cpuMedianMs : undefined,
  ],
  [
    "observation.attach.stalled_neighbor.p95.ms",
    ({ stalled }) => p95Of(stalled.stalled),
  ],
];

/**
 * Samples from the S12a and S12b observation evidence.
 * @param {ObservationEvidence} evidence @param {string} reason
 * @returns {ReadonlyArray<Sample>}
 */
export const observationEvidenceSamples = (evidence, reason) =>
  observationMetrics.map(([metric, read]) => {
    const value = read(evidence);
    return typeof value === "number" && !Number.isNaN(value)
      ? { metric, value }
      : unavailable(metric, reason);
  });

/**
 * S12a commit-to-subscriber latency after idle gaps and idle CPU; S12b
 * delta-to-CLI-line latency, catch-up CPU and the viewer beside a stalled
 * subscriber.
 * @param {RunContext} context @returns {ReadonlyArray<Sample>}
 */
export const observationSamples = (context) => {
  const startedAt = Date.now();
  const run = timed(context, {
    arguments: ["run", "test:observation-benchmark"],
    command: "pnpm",
    cwd: join(context.root, "services/node"),
    timeout: 20 * minute,
  });
  const directory = join(context.root, ".artifacts/benchmarks");
  /** @param {string} name */
  const read = (name) => freshArtifact(join(directory, name), startedAt);
  return observationEvidenceSamples(
    {
      catchUp: read("observation-attach-catch-up.json"),
      claude: read("observation-attach-lines-claude.json"),
      direct: read("observation-attach-lines-direct.json"),
      idle: read("observation-live-idle.json"),
      latency: read("observation-live-latency.json"),
      stalled: read("observation-attach-stalled.json"),
    },
    `test:observation-benchmark wrote no evidence: ${lastLine(run.output)}`,
  );
};

/** @param {unknown} task @returns {ReadonlyArray<Sample>} */
const typecheckSample = (task) => {
  if (
    !isRecord(task) ||
    task.task !== "typecheck" ||
    typeof task.package !== "string"
  ) {
    return [];
  }
  const execution = isRecord(task.execution) ? task.execution : {};
  const cache = isRecord(task.cache) ? task.cache : {};
  const { endTime, exitCode, startTime } = execution;
  return cache.status === "MISS" &&
    exitCode === 0 &&
    typeof startTime === "number" &&
    typeof endTime === "number"
    ? [
        {
          metric: "dx.typecheck.s",
          subject: task.package,
          value: (endTime - startTime) / 1000,
        },
      ]
    : [];
};

/**
 * Typecheck seconds per package from a Turborepo run summary: tasks that
 * ran, not cache hits.
 * @param {unknown} summary @returns {ReadonlyArray<Sample>}
 */
export const typecheckSamples = (summary) =>
  (isRecord(summary) && Array.isArray(summary.tasks)
    ? summary.tasks
    : []
  ).flatMap((/** @type {unknown} */ task) => typecheckSample(task));

/** @param {string} root @param {number} startedAt @returns {unknown} */
const newestRunSummary = (root, startedAt) => {
  const directory = join(root, ".turbo/runs");
  const newest = existsSync(directory)
    ? readdirSync(directory)
        .map((name) => join(directory, name))
        .filter(
          (path) =>
            path.endsWith(".json") && statSync(path).mtimeMs >= startedAt,
        )
        .toSorted(
          (left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs,
        )[0]
    : undefined;
  return newest === undefined
    ? {}
    : /** @type {unknown} */ (JSON.parse(readFileSync(newest, "utf8")));
};

/** Each package's typecheck without the cache, one at a time. @param {RunContext} context @returns {ReadonlyArray<Sample>} */
const typecheckPerPackage = (context) => {
  const startedAt = Date.now();
  const run = timed(context, {
    arguments: [
      "exec",
      "turbo",
      "run",
      "typecheck",
      "--only",
      "--force",
      "--summarize",
      "--concurrency=1",
      "--output-logs=errors-only",
    ],
    command: "pnpm",
    timeout: 30 * minute,
  });
  const samples = typecheckSamples(newestRunSummary(context.root, startedAt));
  return samples.length > 0
    ? samples
    : [
        unavailable(
          "dx.typecheck.s",
          `turbo run typecheck failed: ${lastLine(run.output)}`,
        ),
      ];
};

/** @type {ReadonlyArray<readonly [string, string]>} */
const developerGates = [
  ["dx.check_quality.s", "check:quality"],
  ["dx.test_tooling.s", "test:tooling"],
  ["dx.typecheck_tooling.s", "typecheck:tooling"],
];

/**
 * The developer loop: the gates as a developer runs them, then each
 * package's typecheck.
 * @param {RunContext} context @returns {ReadonlyArray<Sample>}
 */
export const developerLoopSamples = (context) => [
  ...developerGates.map(([metric, script]) => {
    const run = timed(context, {
      arguments: [script],
      command: "pnpm",
      timeout: 30 * minute,
    });
    return run.status === 0
      ? { metric, value: run.milliseconds / 1000 }
      : unavailable(metric, `pnpm ${script} failed: ${lastLine(run.output)}`);
  }),
  ...typecheckPerPackage(context),
];
