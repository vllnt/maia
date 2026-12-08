/**
 * Every metric Maia tracks: what it measures, its owner, unit and better
 * direction, its noise class, and the change that warns or fails. This
 * catalog is the source of truth; docs/contributing/benchmarks.mdx lists the same IDs and
 * a tooling test keeps the two in step.
 *
 * Noise classes: `exact` values repeat for the same source on the same
 * platform (bytes, counts), so any change is real; `timing` values are wall
 * time, compared with repeated samples on one machine and nowhere else.
 */

/**
 * @typedef {"coverage" | "dx" | "health" | "lab" | "lists" | "node" | "observation" | "size" | "startup" | "terminal"} Suite
 * @typedef {"bytes" | "count" | "min" | "ms" | "percent" | "s"} Unit
 * @typedef {"higher" | "lower"} Direction
 * @typedef {"exact" | "timing"} Noise
 * @typedef {"export" | "job" | "package" | "scenario"} SubjectKind
 */

/**
 * A change counts when the head is worse by at least `absolute` units and
 * by at least `relative` of the base value.
 * @typedef {Readonly<{ absolute: number; relative: number }>} Threshold
 */

/**
 * The accepted value past whose `relative` margin a run fails, whatever the
 * base measured.
 * @typedef {Readonly<{ accepted: number; relative: number }>} Ceiling
 */

/**
 * @typedef {Readonly<{
 *   ceiling?: Ceiling;
 *   description: string;
 *   direction: Direction;
 *   fail?: Threshold;
 *   id: string;
 *   noise: Noise;
 *   owner: string;
 *   perPlatform?: true;
 *   status: "collected" | "planned";
 *   subject?: SubjectKind;
 *   suite: Suite;
 *   unit: Unit;
 *   warn?: Threshold;
 * }>} MetricDefinition
 */

/** @typedef {Partial<MetricDefinition> & Readonly<{ description: string; owner: string }>} MetricFields */

/** @type {ReadonlyArray<Suite>} */
export const suites = Object.freeze([
  "size",
  "health",
  "startup",
  "node",
  "observation",
  "coverage",
  "dx",
  "lab",
  "lists",
  "terminal",
]);

/** What `pnpm metrics` runs without `--suite`: seconds, not minutes. */
export const defaultSuites = Object.freeze(
  /** @type {ReadonlyArray<Suite>} */ (["size", "health", "startup"]),
);

/** @type {Readonly<Record<Suite, string>>} */
export const suiteDescriptions = Object.freeze({
  coverage:
    "line and branch coverage per package (every test suite, several minutes)",
  dx: "developer loop durations (check:quality, tooling tests, typecheck per package)",
  health: "codebase health counts (dependencies, baselines, tests)",
  lab: "dev lab stress runs (recorded by pnpm dev:lab scenario stress, not collected here)",
  lists:
    "long lists in the web app (headless Chromium), the SDK and the CLI on a seeded test Node; only when named (minutes, web build included)",
  node: "existing Node benchmarks (startup budget, port lease, event append, hold admission, Pi worker start)",
  observation: "the S12a and S12b observation benchmarks (about five minutes)",
  size: "artifact, package, bundle, declaration and install sizes",
  startup: "CLI cold start",
  terminal:
    "terminal multiplexers (the reference terminal multiplexer, GNU screen) under the same scenarios, Linux; only when named (about 10 minutes, --quick under one)",
});

const sizeWarn = { absolute: 1024, relative: 0.005 };
const sizeFail = { absolute: 16 * 1024, relative: 0.05 };
/**
 * What one pull request may add to a size metric: a larger change fails
 * unless a Metrics-Accepted trailer accepts it. The fail amount is one past
 * the budget, so a change of the budget itself passes. Pull request CI
 * compares with the last green main.
 * @param {number} limit @param {number} warning
 */
const budget = (limit, warning) => ({
  fail: { absolute: limit + 1, relative: 0 },
  warn: { absolute: warning, relative: 0 },
});
const bytesBudget = budget(2 * 1024, 1024);
const filesBudget = budget(8, 1);
const bundleWarn = { absolute: 4096, relative: 0.01 };
const bundleFail = { absolute: 64 * 1024, relative: 0.05 };
const anyIncrease = { absolute: 1, relative: 0 };
const fastTiming = { absolute: 2, relative: 0.05 };
const benchmarkTiming = { absolute: 0.5, relative: 0.1 };
const durationTiming = { absolute: 1, relative: 0.1 };
const tenPercent = { absolute: 0, relative: 0.1 };
/**
 * node.idle.memory.bytes as accepted on the development host (Linux x64,
 * 31 October 2026, three runs on a warm compile cache: 76.2–76.4 MiB):
 * 76 MiB, down from 102 MiB without the cache. terminal.node.base.bytes fails a run more than
 * 10% above it (D-177).
 */
const nodeIdleAccepted = { accepted: 79_691_776, relative: 0.1 };

/** @param {string} id @param {MetricFields} fields @returns {MetricDefinition} */
const bytes = (id, fields) => ({
  direction: "lower",
  fail: sizeFail,
  id,
  noise: "exact",
  status: "collected",
  suite: "size",
  unit: "bytes",
  warn: sizeWarn,
  ...fields,
});

/** @param {string} id @param {MetricFields} fields @returns {MetricDefinition} */
const count = (id, fields) => ({
  direction: "lower",
  id,
  noise: "exact",
  status: "collected",
  suite: "health",
  unit: "count",
  warn: anyIncrease,
  ...fields,
});

/** @param {string} id @param {MetricFields} fields @returns {MetricDefinition} */
const timing = (id, fields) => ({
  direction: "lower",
  id,
  noise: "timing",
  status: "collected",
  suite: "node",
  unit: "ms",
  warn: benchmarkTiming,
  ...fields,
});

const node = "services/node";
const owners = "package owners";
const tooling = "quality tooling";

/** @type {ReadonlyArray<MetricDefinition>} */
const sizeMetrics = [
  bytes("cli.standalone.bytes", {
    ...bytesBudget,
    description:
      "Standalone CLI: the brotli payload plus the loader of apps/cli/dist/bin/maia.mjs, as the build records them in maia.payload.meta.json",
    owner: "apps/cli",
  }),
  bytes("node.standalone.bytes", {
    description:
      "Standalone Node, launcher plus bundle, services/node/dist/bin/maia-node.mjs and maia-node-main.mjs",
    owner: node,
  }),
  bytes("package.pack.bytes", {
    ...bytesBudget,
    description: "npm pack tarball of a public package",
    owner: "release",
    perPlatform: true,
    subject: "package",
  }),
  bytes("package.pack.unpacked_bytes", {
    ...bytesBudget,
    description: "Unpacked npm pack contents of a public package",
    owner: "release",
    perPlatform: true,
    subject: "package",
  }),
  count("package.pack.files", {
    ...filesBudget,
    description: "Files in the npm pack of a public package",
    owner: "release",
    perPlatform: true,
    subject: "package",
    suite: "size",
  }),
  bytes("client.web.js.bytes", {
    description: "Every web JavaScript bundle of the client export",
    fail: bundleFail,
    owner: "apps/client",
    warn: bundleWarn,
  }),
  bytes("client.web.js.gzip_bytes", {
    description: "The same bundles after gzip level 9",
    fail: { absolute: 32 * 1024, relative: 0.05 },
    owner: "apps/client",
    warn: { absolute: 2048, relative: 0.01 },
  }),
  bytes("client.web.entry.bytes", {
    description: "The web entry bundle the browser loads first",
    fail: bundleFail,
    owner: "apps/client",
    warn: bundleWarn,
  }),
  count("client.web.js.files", {
    description: "Web JavaScript bundles (chunks) of the client export",
    owner: "apps/client",
    suite: "size",
  }),
  count("protocol.declarations.files", {
    description:
      "Declaration files a protocol export reaches; its build enforces a ceiling",
    owner: "packages/protocol",
    subject: "export",
    suite: "size",
  }),
  bytes("protocol.declarations.bytes", {
    description: "Bytes of the declaration graph a protocol export reaches",
    owner: "packages/protocol",
    subject: "export",
    warn: { absolute: 1024, relative: 0.01 },
  }),
  bytes("repository.install.bytes", {
    description: "Installed package files under node_modules/.pnpm",
    fail: { absolute: 32 * 1024 * 1024, relative: 0.05 },
    owner: "repository",
    perPlatform: true,
    warn: { absolute: 1024 * 1024, relative: 0.01 },
  }),
  count("repository.lockfile.packages", {
    description: "Package versions in pnpm-lock.yaml",
    fail: { absolute: 20, relative: 0 },
    owner: "repository",
    suite: "size",
  }),
];

/** @type {ReadonlyArray<MetricDefinition>} */
const healthMetrics = [
  count("dependencies.production", {
    description: "dependencies and optionalDependencies of a package",
    fail: anyIncrease,
    owner: owners,
    subject: "package",
  }),
  count("dependencies.development", {
    description: "devDependencies of a package",
    fail: anyIncrease,
    owner: owners,
    subject: "package",
  }),
  count("source.baseline.entries", {
    description: "(rule, path) entries in the source-organization baseline",
    fail: anyIncrease,
    owner: tooling,
  }),
  count("source.baseline.occurrences", {
    description: "Violations the source-organization baseline suppresses",
    fail: anyIncrease,
    owner: tooling,
  }),
  count("lint.baseline.findings", {
    description: "Legacy lint-policy findings in the baseline",
    fail: anyIncrease,
    owner: tooling,
  }),
  count("tests.files", {
    description: "Test files of a package",
    direction: "higher",
    owner: owners,
    subject: "package",
  }),
  count("tests.declared", {
    description: "Test cases declared in source (test( and it( calls)",
    direction: "higher",
    owner: owners,
    subject: "package",
  }),
  count("tests.skipped", {
    description: "Skipped and todo tests declared in source",
    owner: owners,
    subject: "package",
  }),
  count("tests.conditional", {
    description:
      "Tests that run under a condition (runIf, skipIf, skip: <expression>)",
    owner: owners,
    subject: "package",
  }),
  count("tests.flaky.known", {
    description: "Tests named as flaky with their cause (R0b TQ0)",
    owner: owners,
    status: "planned",
  }),
  count("tests.owned_mocks", {
    description:
      "Owned-module mocks and owned double casts in the test-quality baseline (R0b TQ0, TQ1)",
    owner: owners,
    subject: "package",
  }),
  count("effect.gaps", {
    description:
      "Effect-boundary baseline occurrences outside the adapter allow-list (R0b EF2)",
    owner: owners,
    subject: "package",
  }),
  count("coverage.lines", {
    description: "Line coverage of the files a package's tests load (R0b TQ0)",
    direction: "higher",
    owner: owners,
    subject: "package",
    suite: "coverage",
    unit: "percent",
  }),
  count("coverage.branches", {
    description:
      "Branch coverage of the files a package's tests load (R0b TQ0)",
    direction: "higher",
    owner: owners,
    subject: "package",
    suite: "coverage",
    unit: "percent",
  }),
];

/** @type {ReadonlyArray<MetricDefinition>} */
const runtimeMetrics = [
  timing("cli.start.version.ms", {
    description: "One `maia --version` process, spawn to exit",
    owner: "apps/cli",
    suite: "startup",
    warn: fastTiming,
  }),
  timing("cli.start.help.ms", {
    description: "One `maia help` process, spawn to exit",
    owner: "apps/cli",
    suite: "startup",
    warn: fastTiming,
  }),
  timing("node.start.bootstrap.p95.ms", {
    description:
      "Node process start to bootstrap, p95 of 30 starts (startup budget)",
    owner: node,
  }),
  timing("node.start.readiness.p95.ms", {
    description: "Node start to authenticated readiness, p95 of 30 starts",
    owner: node,
  }),
  timing("node.start.database.p95.ms", {
    description:
      "The `database` startup phase (SQLite open and migrate), p95 of 30 starts",
    owner: node,
  }),
  timing("node.request.status.p95.ms", {
    description: "Authenticated loopback status read through the SDK, p95",
    owner: node,
  }),
  timing("node.request.cli_status.p95.ms", {
    description: "`maia status` against a running Node, p95",
    owner: "apps/cli",
  }),
  timing("node.request.mutation.p95.ms", {
    description:
      "An accepted authenticated loopback mutation, p95 (needs a Node benchmark)",
    owner: node,
    status: "planned",
  }),
  timing("port_lease.acquire.p95.ms", {
    description: "S16 port lease grant on a file database, p95 of 1,000 cycles",
    owner: node,
  }),
  timing("events.append.p95.ms", {
    description:
      "D-188 one Session write (command receipt, event, revision) on a file database, p95 of 2,000",
    owner: node,
  }),
  timing("events.prune.batch.p99.ms", {
    description:
      "EV0e one prune batch of 1,000 rows plus its PASSIVE checkpoint while a separate process appends every 5 ms, p99 (opt-in, warn only)",
    owner: node,
  }),
  timing("events.prune.batch.max.ms", {
    description:
      "EV0e the longest prune batch plus PASSIVE checkpoint, contested and with a pinned reader (opt-in, warn only)",
    owner: node,
  }),
  timing("events.prune.truncate.max.ms", {
    description:
      "EV0e the longest non-waiting TRUNCATE checkpoint, with a reader pinned and after its release (opt-in, warn only)",
    owner: node,
  }),
  timing("events.prune.append.p99.ms", {
    description:
      "EV0e append latency seen by a separate issuer during pruning, dispatch to commit, 1,000 ms busy timeout, p99 (opt-in, warn only)",
    owner: node,
  }),
  timing("events.prune.append.max.ms", {
    description:
      "EV0e the slowest append the issuer saw during pruning, contested and with a pinned reader (opt-in, warn only)",
    owner: node,
  }),
  timing("events.prune.dispatch.lateness.max.ms", {
    description:
      "EV0e the longest an append left the issuer after its schedule, queued behind its own blocked append (opt-in, warn only)",
    owner: node,
  }),
  timing("events.prune.batch.cpu.max.ms", {
    description:
      "EV0e the most CPU one prune batch used in the test worker, contested and with a pinned reader (opt-in, warn only)",
    owner: node,
  }),
  timing("events.prune.loop_delay.max.ms", {
    description:
      "EV0e the longest event-loop delay of the test worker while pruning, 5 ms sampling (opt-in, warn only)",
    owner: node,
  }),
  count("events.prune.append.failures", {
    description:
      "EV0e appends that failed during pruning, such as a busy timeout (opt-in, warn only)",
    owner: node,
    suite: "node",
  }),
  timing("session.search.warm.p95.ms", {
    description:
      "THREAD-SEARCH `session.search` on a file database of 5,000 turns over 200 Sessions, seven queries, one open connection, p95 of 140",
    owner: node,
  }),
  timing("session.search.cold.p95.ms", {
    description:
      "THREAD-SEARCH the first `session.search` on a connection that has just opened the file of 5,000 turns, p95 of 30",
    owner: node,
  }),
  bytes("session.search.index.bytes", {
    description:
      "THREAD-SEARCH page bytes of the two full-text indexes (from `dbstat`) over 5,000 turns of about 2.7 MB of text",
    fail: { absolute: 65_536, relative: 0.1 },
    owner: node,
    suite: "node",
    warn: { absolute: 16_384, relative: 0.02 },
  }),
  timing("events.read.p95.ms", {
    description:
      "D-188 `events.read` of a 100-event page from a fresh cursor on a file database of 4,000 events, p95 of 200",
    owner: node,
  }),
  bytes("events.append.bytes_per_event", {
    description:
      "D-188 journal growth per Session write (receipt, event, revision, indexes) on a file database, mean of 2,000",
    fail: { absolute: 32, relative: 0.1 },
    owner: node,
    suite: "node",
    warn: { absolute: 8, relative: 0.02 },
  }),
  bytes("events.row_overhead.bytes", {
    description:
      "D-188 journal page bytes per row (table plus its three indexes, from dbstat) minus payload bytes, after 2,000 Session writes",
    fail: { absolute: 32, relative: 0.1 },
    owner: node,
    suite: "node",
    warn: { absolute: 8, relative: 0.02 },
  }),
  timing("hold.admission.p95.ms", {
    description: "S20 held admission rejection in process, p95 of 30 trials",
    owner: node,
  }),
  timing("hold.admission_http.p95.ms", {
    description:
      "S20 held admission rejection over authenticated HTTP from the built CLI, p95 of 20",
    owner: node,
  }),
  timing("hold.fence.p95.ms", {
    description: "S20 stop fence including runtime end, p95 of 30 trials",
    owner: node,
  }),
  timing("agent.worker.cold_start.ms", {
    description:
      "Managed Pi worker spawn to its initialized event, median of 3 cold starts",
    owner: "packages/agent",
    warn: durationTiming,
  }),
  timing("node.idle.memory.bytes", {
    description: "Node PSS after 3 idle minutes, no Session or terminal (TM0)",
    owner: node,
    unit: "bytes",
    warn: tenPercent,
  }),
  timing("observation.commit_to_subscriber.p95.ms", {
    description: "S12a commit to subscriber after idle gaps, p95 of 100",
    owner: node,
    suite: "observation",
  }),
  timing("observation.idle_cpu.percent", {
    description:
      "S12a Node CPU over 60 idle seconds with every observation slot subscribed",
    owner: node,
    suite: "observation",
    unit: "percent",
    warn: { absolute: 0.2, relative: 0.25 },
  }),
  timing("observation.attach.line.p95.ms", {
    description:
      "S12b harness delta to rendered CLI line, worst p95 of the direct and Claude harnesses at 1 and 100 Sessions",
    owner: node,
    suite: "observation",
  }),
  timing("observation.attach.catch_up.cpu.ms", {
    description:
      "S12b attach catch-up of 1,000 durable records, median CPU of 10 warm attaches",
    owner: node,
    suite: "observation",
  }),
  timing("observation.attach.stalled_neighbor.p95.ms", {
    description:
      "S12b delta to CLI line p95 of a viewer beside a stalled subscriber",
    owner: node,
    suite: "observation",
  }),
];

/** @param {string} id @param {MetricFields} fields @returns {MetricDefinition} */
const developerTiming = (id, fields) =>
  timing(id, { suite: "dx", unit: "s", warn: durationTiming, ...fields });

/** @type {ReadonlyArray<MetricDefinition>} */
const developerMetrics = [
  developerTiming("dx.check_quality.s", {
    description: "`pnpm check:quality` as run, Turborepo cache included",
    owner: tooling,
  }),
  developerTiming("dx.test_tooling.s", {
    description: "`pnpm test:tooling`",
    owner: tooling,
  }),
  developerTiming("dx.typecheck_tooling.s", {
    description: "`pnpm typecheck:tooling`",
    owner: tooling,
  }),
  developerTiming("dx.typecheck.s", {
    description: "Typecheck of one package without the Turborepo cache",
    owner: owners,
    subject: "package",
  }),
  developerTiming("dx.test.s", {
    description: "Test suite of one package (from CI job timings)",
    owner: owners,
    status: "planned",
    subject: "package",
  }),
  developerTiming("dx.ci.job.minutes", {
    description: "Billed minutes of one CI job (Actions API)",
    owner: tooling,
    status: "planned",
    subject: "job",
    unit: "min",
  }),
  developerTiming("dx.hook.pre_commit.s", {
    description: "The pre-commit hook as developers run it",
    owner: tooling,
    status: "planned",
  }),
  developerTiming("dx.hook.pre_push.s", {
    description: "The pre-push hook as developers run it",
    owner: tooling,
    status: "planned",
  }),
];

/** @param {string} id @param {Omit<MetricFields, "owner">} fields @returns {MetricDefinition} */
const labTiming = (id, fields) =>
  timing(id, { owner: tooling, suite: "lab", ...fields });

/** @type {ReadonlyArray<MetricDefinition>} */
const labMetrics = [
  labTiming("lab.stress.turn.ms", {
    description:
      "Dev lab stress: completed-turn latency, Session create to settled turn; one sample per turn, median as value",
    warn: { absolute: 50, relative: 0.2 },
  }),
  labTiming("lab.stress.turns_per_minute", {
    description: "Dev lab stress: turns settled per minute of the run",
    direction: "higher",
    unit: "count",
    warn: { absolute: 1, relative: 0.2 },
  }),
  labTiming("lab.stress.node.rss.bytes", {
    description: "Dev lab stress: peak resident memory of a lab Node",
    unit: "bytes",
    warn: { absolute: 16 * 1024 * 1024, relative: 0.1 },
  }),
  labTiming("lab.stress.node.cpu.ms", {
    description: "Dev lab stress: CPU time the lab Nodes used during the run",
    unit: "ms",
    warn: { absolute: 250, relative: 0.25 },
  }),
];

/** @param {string} id @param {Omit<MetricFields, "owner">} fields @returns {MetricDefinition} */
const listTiming = (id, fields) =>
  timing(id, {
    owner: "apps/web",
    subject: "scenario",
    suite: "lists",
    warn: { absolute: 5, relative: 0.1 },
    ...fields,
  });

/**
 * The list benchmark (apps/web/e2e/bench): one row per list the web app
 * opens, per SDK read and per CLI command, on the same seed every run. Its
 * budgets live in the benchmark (`budgets.ts`), which exits non-zero past
 * them; here every row is wall time or a count that loading order moves, so
 * it warns and never fails.
 * @type {ReadonlyArray<MetricDefinition>}
 */
const listMetrics = [
  listTiming("lists.web.first_row.ms", {
    description:
      "Navigation start to the list's target row in the DOM (a chat: its newest message), median of the runs",
  }),
  listTiming("lists.web.after_read.ms", {
    description:
      "The target row in the DOM after the end of the last read that feeds it (budget 500 ms for a chat)",
  }),
  listTiming("lists.web.interactive.ms", {
    description:
      "Navigation start to the end of the last long task before a second free of them",
  }),
  listTiming("lists.web.script.ms", {
    description: "Renderer script time from navigation to interactive (CDP)",
  }),
  listTiming("lists.web.layout.ms", {
    description:
      "Renderer layout and style time from navigation to interactive (CDP)",
  }),
  listTiming("lists.web.long_tasks.ms", {
    description: "Long tasks summed from navigation to interactive",
  }),
  listTiming("lists.web.heap.bytes", {
    description: "JavaScript heap in use once interactive, after a collection",
    unit: "bytes",
    warn: { absolute: 1024 * 1024, relative: 0.1 },
  }),
  listTiming("lists.web.dom.elements", {
    description: "Elements in the document once interactive",
    unit: "count",
    warn: { absolute: 50, relative: 0.1 },
  }),
  listTiming("lists.web.dom.rows", {
    description:
      "The list's rows in the DOM once interactive (budget: three viewports of rows and 30)",
    unit: "count",
    warn: { absolute: 10, relative: 0.1 },
  }),
  listTiming("lists.web.reads", {
    description: "Node operations the page sent from navigation to interactive",
    unit: "count",
    warn: { absolute: 2, relative: 0.1 },
  }),
  listTiming("lists.web.read.bytes", {
    description:
      "Response bytes of those operations, decoded, from navigation to interactive",
    unit: "bytes",
    warn: { absolute: 4096, relative: 0.1 },
  }),
  listTiming("lists.web.scroll.fps", {
    description:
      "Mean frames per second of a 2 s scroll from one end of the list to the other (budget 55 for a chat)",
    direction: "higher",
    unit: "count",
    warn: { absolute: 3, relative: 0.05 },
  }),
  listTiming("lists.web.scroll.dropped", {
    description: "Frames longer than 25 ms during that scroll",
    unit: "count",
    warn: { absolute: 2, relative: 0.1 },
  }),
  listTiming("lists.node.read.p95.ms", {
    description:
      "A list read's first page straight through the SDK on loopback, p95 of 10 (budget 200 ms)",
  }),
  listTiming("lists.node.read.bytes", {
    description: "The JSON bytes of that page",
    unit: "bytes",
    warn: { absolute: 1024, relative: 0.05 },
  }),
  listTiming("lists.cli.ms", {
    description:
      "A CLI list command against the seeded Node, process start to exit, median of 3",
    warn: { absolute: 10, relative: 0.1 },
  }),
  listTiming("lists.cli.bytes", {
    description: "The bytes that command printed",
    unit: "bytes",
    warn: { absolute: 256, relative: 0.05 },
  }),
];

/** @param {string} id @param {Omit<MetricFields, "owner">} fields @returns {MetricDefinition} */
const terminalTiming = (id, fields) =>
  timing(id, {
    owner: tooling,
    subject: "scenario",
    suite: "terminal",
    ...fields,
  });

/**
 * One row per tool and scenario. A pane's row is the terminal's over the
 * scenario's panes (D-177); the gate against the reference terminal
 * multiplexer waits for Maia's rows (TM2b).
 * @type {ReadonlyArray<MetricDefinition>}
 */
const terminalMetrics = [
  terminalTiming("terminal.cpu.ms", {
    description: "CPU time of the tool's processes during a scenario's window",
    warn: { absolute: 10, relative: 0.2 },
  }),
  terminalTiming("terminal.memory.bytes", {
    description: "Peak PSS on Linux summed across the tool's processes",
    unit: "bytes",
    warn: { absolute: 1024 * 1024, relative: 0.1 },
  }),
  terminalTiming("terminal.disk.bytes", {
    description: "Bytes the tool's processes write to storage during a window",
    unit: "bytes",
    warn: anyIncrease,
  }),
  terminalTiming("terminal.pane.cpu.ms", {
    description: "terminal.cpu.ms over the scenario's panes",
    warn: { absolute: 10, relative: 0.2 },
  }),
  terminalTiming("terminal.pane.memory.bytes", {
    description: "terminal.memory.bytes over the scenario's panes",
    unit: "bytes",
    warn: { absolute: 1024 * 1024, relative: 0.1 },
  }),
  terminalTiming("terminal.pane.disk.bytes", {
    description: "terminal.disk.bytes over the scenario's panes",
    unit: "bytes",
    warn: anyIncrease,
  }),
  terminalTiming("terminal.echo.ms", {
    description: "Keystroke to echo through an attached client, p95, local",
    warn: { absolute: 1, relative: 0.2 },
  }),
  terminalTiming("terminal.attach.ms", {
    description:
      "Client start until all 10 panes have drawn their first frame, median",
    warn: { absolute: 10, relative: 0.2 },
  }),
  timing("terminal.node.base.bytes", {
    ceiling: nodeIdleAccepted,
    description:
      "The idle Node's memory with no terminal open, as node.idle.memory.bytes measures it",
    owner: tooling,
    suite: "terminal",
    unit: "bytes",
    // The ceiling is this row's rule: no warning against the base.
    warn: undefined,
  }),
];

/** @type {ReadonlyArray<MetricDefinition>} */
export const metricCatalog = Object.freeze([
  ...sizeMetrics,
  ...healthMetrics,
  ...runtimeMetrics,
  ...developerMetrics,
  ...labMetrics,
  ...listMetrics,
  ...terminalMetrics,
]);

const byId = new Map(metricCatalog.map((metric) => [metric.id, metric]));

/** @param {string} id @returns {MetricDefinition | undefined} */
export const findMetric = (id) => byId.get(id);

/** The suites `all` leaves out: terminal starts other tools, lists a browser and a seeded Node. */
const whenNamed = new Set(["lists", "terminal"]);

/** `all` leaves out the suites that run when named. @param {string} value @returns {ReadonlyArray<Suite>} */
export const parseSuites = (value) => {
  const names =
    value === "all"
      ? suites.filter((suite) => !whenNamed.has(suite))
      : value.split(",");
  const unknown = names.filter(
    (name) => !suites.includes(/** @type {Suite} */ (name)),
  );
  if (unknown.length > 0) {
    throw new Error(
      `Unknown suite ${unknown.join(", ")}; use all or ${suites.join(", ")}.`,
    );
  }
  return /** @type {ReadonlyArray<Suite>} */ ([...new Set(names)]);
};
