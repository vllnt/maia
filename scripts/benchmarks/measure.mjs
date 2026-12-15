import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";
import { nodeRootFolder } from "../lib/temporary-directory.mjs";

import {
  BUSY_LOAD,
  decodeKpiResult,
  environmentOf,
  judge,
  KPI_SCHEMA,
  load1,
  seriesOf,
  writeKpiResult,
} from "./kpi-result.mjs";
import {
  answerOf,
  createSession,
  guard,
  memoryOf,
  messageOf,
  readyNode,
  recordTime,
  sendTurn,
  sessionFailure,
  setUp,
  startNode,
  stopSession,
  tearDown,
} from "./measure-node.mjs";
import {
  at,
  cannotDrive,
  driveFlow,
  killGroup,
  removeFolders,
  REPOSITORY_ROOT,
  stop,
} from "./onboarding-drive.mjs";
import { packBuild } from "./packed-build.mjs";
import { providerConnect } from "./provider-connect.mjs";

/**
 * Measures a story's KPI unattended and prints one `maia.bench.kpi/v1`
 * result (`kpi-result.mjs`). Each Node it starts has its own throwaway root
 * (`measure-node.mjs`). Apart from `install`, a KPI runs this checkout's
 * build against the stand-in agent of `apps/web/e2e/codex-driver.ts`, which
 * leaves the model's time out: the number measures Maia's own time.
 *
 *   node scripts/benchmarks/measure.mjs <kpi> [--runs <n>] [--warmup <n>] [--sessions 0,1,10,16] [--idle-seconds <n>] [--out <folder>]
 *
 * @typedef {import("./kpi-result.mjs").Series} Series
 * @typedef {import("./kpi-result.mjs").BudgetRule} BudgetRule
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").Ready} Ready
 * @typedef {import("./measure-node.mjs").RunningNode} RunningNode
 * @typedef {import("./onboarding-drive.mjs").Fixture} Fixture
 * @typedef {Readonly<{ idleSeconds: number; runs: number; sessions: ReadonlyArray<number>; warmup: number }>} Options
 * @typedef {import("./kpi-result.mjs").Harness} Harness
 * @typedef {{ blocked?: string; executor: string; harnesses?: Harness[]; loads: number[]; notes: string[]; series: Series[] }} Measured
 * @typedef {Readonly<{ budgets: ReadonlyArray<BudgetRule>; measure: (options: Options) => Promise<Measured>; runs: number; warmup: number }>} Kpi
 * @typedef {Readonly<{ fixture: Guarded; install: NodeJS.ProcessEnv; pnpmHome: string }>} Where the folders and environments of one install run
 */

const STAND_IN = "codex-cli (stand-in agent)";
const KUMQUAT = "Reply with the word kumquat.";

/** Runs `count` steps in order. @template T @param {number} count @param {(index: number) => Promise<T>} step @returns {Promise<T[]>} */
const repeat = (count, step) =>
  Array.from({ length: count }).reduce(
    (/** @type {Promise<T[]>} */ previous, _value, index) =>
      previous.then(async (done) => [...done, await step(index)]),
    Promise.resolve(/** @type {T[]} */ ([])),
  );

/** The values present, without `undefined`. @template T @param {ReadonlyArray<T | undefined>} values @returns {T[]} */
const defined = (values) =>
  values.flatMap((value) => (value === undefined ? [] : [value]));

/** A series of the samples, none without samples. @param {string} name @param {Series["unit"]} unit @param {ReadonlyArray<number | undefined>} samples */
const seriesIfAny = (name, unit, samples) => {
  const present = defined(samples);
  return present.length === 0 ? [] : [seriesOf(name, unit, present)];
};

/**
 * One field of every sample.
 * @template T @template {keyof T} K
 * @param {ReadonlyArray<T>} samples @param {K} key
 * @returns {Array<T[K]>}
 */
const pick = (samples, key) => samples.map((sample) => sample[key]);

/** A Session with a first message, once it has answered. @param {Ready} ready */
const answeredSession = async (ready) => {
  const { session } = await createSession(ready, KUMQUAT);
  await recordTime(ready.fixture, session, answerOf());
  return session;
};

/**
 * KPI 2: a new Session to its first answer. The clock starts as `maia
 * session create` spawns and stops at the `recordedAt` of the first
 * completed assistant message. Warm-up Sessions do not count.
 * @param {Options} options @returns {Promise<Measured>}
 */
const startAndSend = async ({ runs, warmup }) => {
  const ready = await readyNode(true);
  const loads = /** @type {number[]} */ ([]);
  try {
    const samples = await repeat(warmup + runs, async () => {
      loads.push(load1());
      const began = Date.now();
      const { session } = await createSession(ready, KUMQUAT);
      const answered = await recordTime(ready.fixture, session, answerOf());
      await stopSession(ready.fixture, session);
      return answered - began;
    });
    const notes = [
      ...ready.notes,
      "each run opens a new Session on the same Node and stops it once it has answered",
    ];
    return {
      executor: STAND_IN,
      loads,
      notes,
      series: [seriesOf("first-answer", "ms", samples.slice(warmup))],
    };
  } finally {
    await tearDown(ready.fixture, ready.node);
  }
};

/**
 * One restart of the Node under a Session: the time from the new Node's
 * spawn to its ready line, and to the answer to a new message. A Session
 * that comes back failed gives its failure instead of an answer.
 * @param {{ node?: RunningNode }} state @param {Readonly<{ fixture: Guarded; session: string; signal: "SIGKILL" | "SIGTERM" }>} target @param {number} index
 * @returns {Promise<{ back?: number; blocked?: string; ready: number }>}
 */
const restartOnce = async (state, { fixture, session, signal }, index) => {
  if (state.node !== undefined) {
    if (signal === "SIGKILL") killGroup(state.node.child, "SIGKILL");
    await stop(state.node.child);
  }
  state.node = undefined;
  const node = await startNode(fixture);
  state.node = node;
  const ready = Date.now() - node.spawnedAt;
  const failure = await sessionFailure(fixture, session);
  if (failure !== undefined) return { blocked: failure, ready };
  const turn = await sendTurn(fixture, session, {
    text: `Reply with the word kumquat, run ${String(index + 1)}.`,
  });
  return {
    back: (await recordTime(fixture, session, answerOf(turn))) - node.spawnedAt,
    ready,
  };
};

/**
 * The restart KPI's result; a Session that came back failed blocks it, and
 * a blocked result gets no budget verdict (`verdictsOf`).
 * @param {Readonly<{ loads: number[]; notes: string[]; signal: string }>} context
 * @param {ReadonlyArray<{ back?: number; blocked?: string; ready: number }>} samples
 * @returns {Measured}
 */
const resumeMeasured = ({ loads, notes, signal }, samples) => {
  const [failure] = defined(pick(samples, "blocked"));
  const blocked = `after ${signal} the Session came back failed and needs a person: ${String(failure).slice(0, 300)}`;
  return {
    ...(failure === undefined ? {} : { blocked }),
    executor: STAND_IN,
    loads,
    notes,
    series: [
      ...seriesIfAny("back-to-work", "ms", pick(samples, "back")),
      ...seriesIfAny("node-ready", "ms", pick(samples, "ready")),
    ],
  };
};

/** The note for how the Node stops. @param {"SIGKILL" | "SIGTERM"} signal */
const stopNote = (signal) =>
  signal === "SIGKILL"
    ? "the Node's process group, the agent included, gets SIGKILL while the Session is idle"
    : "the Node gets SIGTERM and drains while the Session is idle";

/**
 * KPI 3: back to work after the Node restarts (SIGTERM) or gets killed
 * (SIGKILL to its process group). The clock starts as the new Node spawns
 * and stops at the `recordedAt` of the answer to a message sent to the
 * Session opened before. `node-ready` runs to the Node's ready line.
 * @param {"SIGKILL" | "SIGTERM"} signal @returns {(options: Options) => Promise<Measured>}
 */
const resumeAfter =
  (signal) =>
  async ({ runs }) => {
    const ready = await readyNode(true);
    /** @type {{ node?: RunningNode }} */
    const state = { node: ready.node };
    const loads = /** @type {number[]} */ ([]);
    try {
      const session = await answeredSession(ready);
      const target = { fixture: ready.fixture, session, signal };
      const samples = await repeat(runs, (index) => {
        loads.push(load1());
        return restartOnce(state, target, index);
      });
      const notes = [...ready.notes, stopNote(signal)];
      return resumeMeasured({ loads, notes, signal }, samples);
    } finally {
      await tearDown(ready.fixture, state.node);
    }
  };

/**
 * One idle-footprint run: `count` answered Sessions, `idleSeconds` of quiet,
 * then the PSS of the Node and of the Node with every descendant; a Node
 * that ended during the wait throws, which blocks its count.
 * @param {number} count @param {number} idleSeconds @param {string[]} notes
 */
const idleOnce = async (count, idleSeconds, notes) => {
  const ready = await readyNode(true);
  notes.push(...ready.notes);
  try {
    await repeat(count, () => answeredSession(ready));
    await sleep(idleSeconds * 1000);
    return memoryOf(ready.node.child.pid ?? 0, ready.fixture.root);
  } finally {
    await tearDown(ready.fixture, ready.node);
  }
};

/**
 * One count's two series, or the reason the Node refused that count of idle
 * Sessions. A count above a refused one gets skipped.
 * @param {number} count @param {Options} options
 * @param {Readonly<{ blocked: string[]; loads: number[]; notes: string[] }>} context
 * @returns {Promise<Series[]>}
 */
const idleCount = async (count, { idleSeconds, runs }, context) => {
  if (context.blocked.length > 0) return [];
  try {
    const samples = await repeat(runs, () => {
      context.loads.push(load1());
      return idleOnce(count, idleSeconds, context.notes);
    });
    const name = String(count);
    return [
      ...seriesIfAny(`node-pss-${name}`, "bytes", pick(samples, "node")),
      ...seriesIfAny(`tree-pss-${name}`, "bytes", pick(samples, "tree")),
      ...seriesIfAny(`tree-rss-${name}`, "bytes", pick(samples, "treeRss")),
    ];
  } catch (error) {
    context.blocked.push(
      `${String(count)} idle Sessions: ${messageOf(error).slice(0, 300)}`,
    );
    return [];
  }
};

/**
 * KPI 4: the Node's PSS (`node-pss-<n>`), and the PSS and resident set of
 * the Node with every descendant (`tree-pss-<n>`, `tree-rss-<n>`), once `n`
 * Sessions have answered and stayed idle. The story's `rssMiB` judges
 * `tree-rss-16`: PSS never exceeds RSS, so it cannot stand in for it. Each run starts from a fresh root whose Node has started once
 * before, uncounted.
 * @param {Options} options @returns {Promise<Measured>}
 */
const idleFootprint = async (options) => {
  const context = {
    blocked: /** @type {string[]} */ ([]),
    loads: /** @type {number[]} */ ([]),
    notes: /** @type {string[]} */ ([]),
  };
  const counts = options.sessions.toSorted((left, right) => left - right);
  const series = await repeat(counts.length, (index) =>
    idleCount(counts[index] ?? 0, options, context),
  );
  const idle = `PSS and RSS read after ${String(options.idleSeconds)} idle seconds`;
  const notes = [
    ...new Set([
      ...context.notes,
      `${idle}; the tree holds the Node and every descendant`,
    ]),
  ];
  const [blocked] = context.blocked;
  return {
    ...(blocked === undefined ? {} : { blocked }),
    executor: STAND_IN,
    loads: context.loads,
    notes,
    series: series.flat(),
  };
};

/**
 * One steer: a Session holds its turn running (`Hold:`), the steer goes with
 * `session turn send --now` half a second after the turn's first record, and
 * the clock stops at the `recordedAt` of the agent's answer to the steer.
 * @param {Ready} ready @param {number} index
 */
const steerOnce = async (ready, index) => {
  const { session, turn } = await createSession(
    ready,
    "Hold: keep working until steered.",
  );
  await recordTime(
    ready.fixture,
    session,
    (record) => at(record, ["turnId"]) === turn,
  );
  await sleep(500);
  const words = `take the second fix, run ${String(index + 1)}`;
  const began = Date.now();
  await sendTurn(ready.fixture, session, { now: true, text: words });
  const seen = await recordTime(
    ready.fixture,
    session,
    answerOf(undefined, (text) => text.startsWith(`Steered: ${words}`)),
  );
  await stopSession(ready.fixture, session);
  return seen - began;
};

/** KPI 5: a steer to the agent's answer to the steer. @param {Options} options @returns {Promise<Measured>} */
const steer = async ({ runs, warmup }) => {
  const ready = await readyNode(true);
  const loads = /** @type {number[]} */ ([]);
  try {
    const samples = await repeat(warmup + runs, (index) => {
      loads.push(load1());
      return steerOnce(ready, index);
    });
    const notes = [
      ...ready.notes,
      "the steer goes 0.5 s after the held turn's first record, so the agent holds the turn",
    ];
    return {
      executor: STAND_IN,
      loads,
      notes,
      series: [seriesOf("steer-seen", "ms", samples.slice(warmup))],
    };
  } finally {
    await tearDown(ready.fixture, ready.node);
  }
};

/** A command's wall time in seconds and its output; a failure names the command. @param {Readonly<{ arguments: ReadonlyArray<string>; command: string; environment: NodeJS.ProcessEnv; root: string }>} run */
const timed = ({ arguments: arguments_, command, environment, root }) => {
  const began = Date.now();
  const result = spawnSync(command, arguments_, {
    cwd: root,
    encoding: "utf8",
    env: environment,
    timeout: 600_000,
  });
  if (result.status !== 0)
    throw new Error(
      `${command} ${arguments_.join(" ")} exited ${String(result.status)}: ${result.stderr.trim().slice(-300)}`,
    );
  return { seconds: (Date.now() - began) / 1000, stdout: result.stdout };
};

/** The agent harness whose CLI this PATH finds, Claude Code first. */
const signedInHarness = () =>
  [
    ["claude-code", "claude"],
    ["codex-cli", "codex"],
  ].find(
    ([, program]) =>
      spawnSync("sh", ["-c", `command -v ${String(program)}`]).status === 0,
  )?.[0];

/** The caller's variables an install run keeps: no `MAIA_*` one reaches the CLI under test. */
const CALLER_KEYS = ["HOME", "LANG", "PATH", "SHELL", "TERM", "USER"];

const INSTALL_FOLDERS = [
  "home",
  "pnpm",
  "maia-home",
  "state",
  "config",
  "data",
  "run",
  "repository",
];

/**
 * The environments of one install run under `root`, from an allow-list of
 * the caller's variables (`CALLER_KEYS`): a caller inside a Maia Session
 * holds variables that would point the CLI at that Session's Node. The
 * install lines get a fresh HOME, so they start from an empty pnpm store;
 * the Node keeps the caller's HOME, so the agent finds its own sign-in, while
 * Maia's own state sits under the root.
 * @param {string} root @param {NodeJS.ProcessEnv} caller
 * @returns {Readonly<{ environment: NodeJS.ProcessEnv; install: NodeJS.ProcessEnv }>}
 */
export const installEnvironments = (root, caller) => {
  const kept = Object.fromEntries(
    CALLER_KEYS.flatMap((key) =>
      caller[key] === undefined ? [] : [[key, caller[key]]],
    ),
  );
  const pnpmHome = join(root, "pnpm");
  const bin = join(pnpmHome, "bin");
  const path = [bin, dirname(process.execPath), caller.PATH ?? ""];
  const maia = {
    ...kept,
    ["PATH"]: path.join(":"),
    ["XDG_CONFIG_HOME"]: join(root, "config"),
    ["XDG_DATA_HOME"]: join(root, "data"),
    ["XDG_STATE_HOME"]: join(root, "state"),
  };
  const own = { ["MAIA_BENCH_CLI"]: join(bin, "maia"), ["TMPDIR"]: root };
  const home = { ["MAIA_HOME"]: join(root, "maia-home") };
  const run = { ["XDG_RUNTIME_DIR"]: join(root, "run") };
  const install = {
    ...maia,
    ["HOME"]: join(root, "home"),
    ["PNPM_HOME"]: pnpmHome,
    ["XDG_CACHE_HOME"]: join(root, "data"),
  };
  return { environment: { ...maia, ...own, ...home, ...run }, install };
};

/**
 * The folders and environments of one install run under `root`, guarded
 * until `tearDown`.
 * @param {string} root
 * @returns {Promise<Where>}
 */
const installRoot = async (root) => {
  const folders = INSTALL_FOLDERS.map((name) => join(root, name));
  await Promise.all(folders.map((path) => mkdir(path, { mode: 0o700 })));
  const pnpmHome = join(root, "pnpm");
  const { environment, install } = installEnvironments(root, process.env);
  const repository = join(root, "repository");
  const fixture = guard({ bin: pnpmHome, environment, repository, root });
  return { fixture, install, pnpmHome };
};

/** The quick start's install lines; resolves with their seconds and the installed version. @param {Where} where */
const installLines = ({ fixture, install, pnpmHome }) => {
  /** @param {string} command @param {ReadonlyArray<string>} arguments_ */
  const run = (command, arguments_) =>
    timed({
      arguments: arguments_,
      command,
      environment: install,
      root: fixture.root,
    });
  run("pnpm", ["config", "set", "minimum-release-age", "0", "--global"]);
  const ran = [
    run("pnpm", [
      "config",
      "set",
      "package-import-method",
      "clone-or-copy",
      "--global",
    ]),
    run("pnpm", ["add", "-g", "@maiaos/cli@canary"]),
    run("pnpm", ["add", "-g", "@maiaos/node@canary"]),
    run(join(pnpmHome, "bin", "maia"), ["version"]),
  ];
  const total = ran.reduce((sum, line) => sum + line.seconds, 0);
  return {
    seconds: Math.round(total * 1000) / 1000,
    version: ran.at(-1)?.stdout.trim().split("\n")[0] ?? "unknown",
  };
};

/**
 * The first-run path of the installed build: its Node, `maia setup --yes`
 * and a first Session, with the default Session limits; resolves with the
 * seconds from the Node's spawn to the first completed answer.
 * @param {Where} where @param {string} harness @param {{ node?: RunningNode }} state
 */
const firstRun = async ({ fixture, pnpmHome }, harness, state) => {
  initializeFixtureRepository(fixture.repository);
  runIsolatedGit({
    arguments: ["commit", "--quiet", "--allow-empty", "-m", "Start"],
    cwd: fixture.repository,
  });
  const settings = "[node]\nheadroom_enabled = false\n";
  await writeFile(join(fixture.root, "maia-home", "config.toml"), settings);
  const node = await startNode(fixture, [join(pnpmHome, "bin", "maia-node")]);
  state.node = node;
  const project = await setUp(fixture);
  const ready = {
    fixture,
    node,
    notes: [],
    placement: ["--base", "HEAD"],
    project,
  };
  const { session } = await createSession(
    ready,
    "Reply with the single word ready.",
    harness,
  );
  return (
    ((await recordTime(fixture, session, answerOf())) - node.spawnedAt) / 1000
  );
};

/**
 * One install run on a fresh root: the install, then the first run when an
 * agent CLI exists. A failing step gives its message.
 * @param {string | undefined} harness @param {string[]} notes
 * @returns {Promise<{ blocked?: string; first?: number; install?: number }>}
 */
const installOnce = async (harness, notes) => {
  const where = await installRoot(
    await realpath(await mkdtemp(join(tmpdir(), "maia-install-"))),
  );
  /** @type {{ install?: number; node?: RunningNode }} */
  const state = {};
  try {
    const { seconds, version } = installLines(where);
    state.install = seconds;
    notes.push(`installed ${version}`);
    if (harness === undefined)
      return {
        blocked: "no coding-agent CLI (claude or codex) on this PATH",
        install: seconds,
      };
    return { first: await firstRun(where, harness, state), install: seconds };
  } catch (error) {
    return { blocked: messageOf(error).slice(0, 300), install: state.install };
  } finally {
    await tearDown(where.fixture, state.node);
  }
};

/**
 * KPI 1: the published canary installed by the quick start's lines into an
 * empty pnpm home, then its first-run path to a first answer from an agent
 * CLI that has signed in on this machine already.
 * @param {Options} options @returns {Promise<Measured>}
 */
const installAndFirstRun = async ({ runs }) => {
  const harness = signedInHarness();
  const loads = /** @type {number[]} */ ([]);
  const notes = [
    "the install lines run with a fresh HOME and pnpm store, so every package downloads",
    "pnpm's minimum-release-age is 0 in that fresh HOME, set before the clock starts: pnpm 11 waits 7 days by default and would install an older version than the current canary",
    "maia setup runs with --yes and does not ask",
    "the first run keeps the default Session limits: it opens one Session",
    "the installed Node's CPU headroom check is off, so a busy host cannot refuse the Session",
  ];
  const samples = await repeat(runs, () => {
    loads.push(load1());
    return installOnce(harness, notes);
  });
  const [blocked] = defined(pick(samples, "blocked"));
  return {
    ...(blocked === undefined ? {} : { blocked }),
    executor: harness ?? "none",
    loads,
    notes: [...new Set(notes)],
    series: [
      ...seriesIfAny("install", "s", pick(samples, "install")),
      ...seriesIfAny("first-run", "s", pick(samples, "first")),
    ],
  };
};

/**
 * The pnpm the install lines run: the one that runs this command, so
 * `pnpm bench:measure` gives the checkout's own pinned pnpm, whose download
 * stays out of the clock.
 * @param {NodeJS.ProcessEnv} environment
 */
export const pnpmOf = (environment) => {
  const entry = environment.npm_execpath ?? "";
  if (!/\/pnpm\.(?:c|m)?js$/u.test(entry))
    throw new Error(
      "first-run runs the install lines with the pnpm that runs it; start it as pnpm bench:measure first-run",
    );
  return entry;
};

/**
 * One first run's sample and notes, or the reason it stopped.
 * @param {import("./onboarding-drive.mjs").Install} install @param {string[]} notes
 * @returns {Promise<{ blocked?: string; first?: number }>}
 */
const firstRunOnce = async (install, notes) => {
  try {
    const result = await driveFlow({ install });
    notes.push(
      ...result.adaptations,
      ...result.substitutions,
      `a ${result.kind} run: the shell ran ${String(result.ran)} commands, the CLI asked ${String(result.prompts)} questions, answered y, in ${String(result.terminals)} terminal`,
    );
    return { first: result.firstAnswerMs };
  } catch (error) {
    return { blocked: messageOf(error).slice(0, 300) };
  }
};

/**
 * KPI 1, the first run: this checkout's build, packed, goes on a fresh root
 * through the quick start's own lines, typed in order (the onboarding
 * drive), to the first answer of the stand-in agent. The clock starts at
 * the flow's first line and stops at the Node's `recordedAt` of the first
 * completed answer; the stand-in sends its answer whole, so its first token
 * arrives with it. Packing runs once, before every clock.
 * @param {Options} options @returns {Promise<Measured>}
 */
const firstRunFromPack = async ({ runs }) => {
  const pnpm = pnpmOf(process.env);
  const folder = await realpath(
    await mkdtemp(join(nodeRootFolder(), "maia-first-run-")),
  );
  const loads = /** @type {number[]} */ ([]);
  const notes = [
    "the install line takes this checkout's build, packed, in place of the published canary; every other package downloads into an empty pnpm store",
    "the install lines run the pnpm that runs the command, with a fresh HOME",
  ];
  try {
    const install = { packages: await packBuild(folder), pnpm };
    const samples = await repeat(runs, () => {
      loads.push(load1());
      return firstRunOnce(install, notes);
    });
    const [blocked] = defined(pick(samples, "blocked"));
    return {
      ...(blocked === undefined ? {} : { blocked }),
      executor: STAND_IN,
      loads,
      notes: [...new Set(notes)],
      series: seriesIfAny("first-answer", "ms", pick(samples, "first")),
    };
  } finally {
    await removeFolders(folder);
  }
};

/** A p95 rule. @param {string} story @param {string} budget @param {Readonly<{ series: string; toUnit: number }>} target @returns {BudgetRule} */
const p95Of = (story, budget, { series, toUnit }) => ({
  budget,
  series,
  statistic: "p95",
  story,
  toUnit,
});

const MS = 1000;

/** The KPIs, by ID, with the story budgets that judge each. @type {Readonly<Record<string, Kpi>>} */
export const KPIS = {
  ["first-run"]: {
    budgets: [
      p95Of("first-run", "wallSeconds", { series: "first-answer", toUnit: MS }),
    ],
    measure: firstRunFromPack,
    runs: 5,
    warmup: 0,
  },
  ["idle-footprint"]: {
    budgets: [
      p95Of("idle-footprint", "rssMiB", {
        series: "tree-rss-16",
        toUnit: 1024 * 1024,
      }),
    ],
    measure: idleFootprint,
    runs: 3,
    warmup: 0,
  },
  install: {
    budgets: [
      p95Of("install", "wallSeconds", { series: "install", toUnit: 1 }),
      p95Of("first-run", "wallSeconds", { series: "first-run", toUnit: 1 }),
    ],
    measure: installAndFirstRun,
    runs: 1,
    warmup: 0,
  },
  ["provider-connect"]: {
    budgets: [
      p95Of("provider-connect", "wallSeconds", { series: "flow", toUnit: MS }),
    ],
    measure: providerConnect,
    runs: 5,
    warmup: 0,
  },
  ["resume-after-kill"]: {
    budgets: [
      p95Of("resume-after-kill", "recoverySeconds", {
        series: "back-to-work",
        toUnit: MS,
      }),
    ],
    measure: resumeAfter("SIGKILL"),
    runs: 5,
    warmup: 0,
  },
  ["resume-after-restart"]: {
    budgets: [
      p95Of("resume-after-restart", "wallSeconds", {
        series: "back-to-work",
        toUnit: MS,
      }),
    ],
    measure: resumeAfter("SIGTERM"),
    runs: 5,
    warmup: 0,
  },
  ["start-and-send"]: {
    budgets: [
      p95Of("start-and-send", "wallSeconds", {
        series: "first-answer",
        toUnit: MS,
      }),
    ],
    measure: startAndSend,
    runs: 20,
    warmup: 3,
  },
  steer: {
    budgets: [
      p95Of("steer", "wallSeconds", { series: "steer-seen", toUnit: MS }),
    ],
    measure: steer,
    runs: 20,
    warmup: 3,
  },
};

/**
 * The command line without `--out` and its folder: a result names no path.
 * @param {ReadonlyArray<string>} argv the arguments after the script
 */
export const commandOf = (argv) =>
  [
    "node scripts/benchmarks/measure.mjs",
    ...argv.filter(
      (value, index) => value !== "--out" && argv[index - 1] !== "--out",
    ),
  ].join(" ");

/** The value after `flag`, undefined when absent; a flag without a value throws. @param {ReadonlyArray<string>} rest @param {string} flag */
const valueAt = (rest, flag) => {
  const index = rest.indexOf(flag);
  if (index === -1) return;
  const value = rest[index + 1];
  if (value === undefined || value.startsWith("--"))
    throw new Error(`${flag} needs a value`);
  return value;
};

/** A whole number at `flag`, `fallback` when absent. @param {ReadonlyArray<string>} rest @param {string} flag @param {Readonly<{ fallback: number; least: number }>} bounds */
const countOf = (rest, flag, { fallback, least }) => {
  const value = valueAt(rest, flag);
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(number) || number < least)
    throw new Error(`${flag} takes a whole number, ${String(least)} or more`);
  return number;
};

/**
 * The KPI and its options from the command line. An unknown KPI, a bad
 * number, a flag without its value, or `--warmup` for a KPI that runs no
 * warm-up throws and names it.
 * @param {ReadonlyArray<string>} argv
 */
export const parseArguments = (argv) => {
  const [id = "", ...rest] = argv;
  const kpi = KPIS[id];
  if (kpi === undefined)
    throw new Error(
      `unknown KPI '${id}'; one of ${Object.keys(KPIS).join(", ")}`,
    );
  if (kpi.warmup === 0 && rest.includes("--warmup"))
    throw new Error(`${id} runs no warm-up, so it takes no --warmup`);
  const sessions = (valueAt(rest, "--sessions") ?? "0,1,10,16")
    .split(",")
    .map(Number);
  if (sessions.some((number) => !Number.isInteger(number) || number < 0))
    throw new Error("--sessions takes whole numbers separated by commas");
  return {
    id,
    kpi,
    options: {
      idleSeconds: countOf(rest, "--idle-seconds", { fallback: 60, least: 0 }),
      runs: countOf(rest, "--runs", { fallback: kpi.runs, least: 1 }),
      sessions,
      warmup: countOf(rest, "--warmup", { fallback: kpi.warmup, least: 0 }),
    },
    out: valueAt(rest, "--out"),
  };
};

/** One git command in this checkout, its output trimmed. @param {ReadonlyArray<string>} arguments_ */
const git = (arguments_) =>
  spawnSync("git", arguments_, {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  }).stdout.trim();

/** The checkout's commit, with `-dirty` for uncommitted changes. */
const commitOf = () => {
  const head = git(["rev-parse", "HEAD"]);
  return git(["status", "--porcelain"]) === "" ? head : `${head}-dirty`;
};

/** A story's budgets. @param {string} story */
const budgetsOf = async (story) =>
  /** @type {Readonly<Record<string, number>>} */ (
    at(
      parse(
        await readFile(
          join(REPOSITORY_ROOT, "scripts/benchmarks/stories", `${story}.yaml`),
          "utf8",
        ),
      ),
      ["budgets"],
    ) ?? {}
  );

/**
 * Judges the measured series against the KPI's story budgets. A blocked
 * result gets none: its series miss the runs that did not finish.
 * @param {Kpi} kpi @param {Measured} measured
 */
export const verdictsOf = async (kpi, measured) =>
  measured.blocked === undefined
    ? defined(
        await Promise.all(
          kpi.budgets.map(async (rule) =>
            judge(measured.series, await budgetsOf(rule.story), rule),
          ),
        ),
      )
    : [];

/**
 * A reason or note without a fixture root or the home folder in it.
 * @param {string} text @param {string | undefined} home
 */
export const redact = (text, home) => {
  const rooted = text.replaceAll(
    /[^\s'"]*\/maia-(?:first-run|install|onboarding|provider-connect)-[^\s'"/]+/gu,
    "<root>",
  );
  return home === undefined || home === ""
    ? rooted
    : rooted.replaceAll(home, "$HOME");
};

/** @param {string} text */
const clean = (text) => redact(text, process.env.HOME);

/** A harness row without a fixture root or the home folder in its words. @param {Harness} harness @returns {Harness} */
const cleanHarness = ({ personSteps, reason, ...rest }) => ({
  ...rest,
  personSteps: personSteps.map(clean),
  ...(reason === undefined ? {} : { reason: clean(reason) }),
});

/**
 * The KPI's measurement, or a blocked one without a series when it threw.
 * @param {Promise<Measured>} measuring @returns {Promise<Measured>}
 */
export const settled = (measuring) =>
  measuring.catch((/** @type {unknown} */ error) => ({
    blocked: messageOf(error).slice(0, 300),
    executor: "not reached",
    loads: [load1()],
    notes: [],
    series: [],
  }));

/**
 * Measures one KPI and builds its result, judged against its stories'
 * budgets; a step that did not finish makes the result `blocked`, with no
 * verdict.
 * @param {ReadonlyArray<string>} argv
 */
export const measure = async (argv) => {
  const { id, kpi, options } = parseArguments(argv);
  const reason = id === "install" ? undefined : cannotDrive();
  if (reason !== undefined) throw new Error(reason);
  const measuredAt = new Date().toISOString();
  const measured = await settled(kpi.measure(options));
  return decodeKpiResult({
    ...(measured.blocked === undefined
      ? {}
      : { blocked: clean(measured.blocked) }),
    budgets: await verdictsOf(kpi, measured),
    busyHost: measured.loads.some((load) => load > BUSY_LOAD),
    command: commandOf(argv),
    commit: commitOf(),
    environment: environmentOf(measured.loads),
    executor: measured.executor,
    ...(measured.harnesses === undefined
      ? {}
      : { harnesses: measured.harnesses.map(cleanHarness) }),
    kpi: id,
    measuredAt,
    notes: measured.notes.map(clean),
    runs: options.runs,
    schema: KPI_SCHEMA,
    series: measured.series,
    story: id,
    warmup: options.warmup,
  });
};

/** Prints the result, writes it with `--out`, and exits 1 when a step blocked or a budget failed. */
const main = async () => {
  const argv = process.argv.slice(2);
  const { out } = parseArguments(argv);
  const result = await measure(argv);
  process.stdout.write(`${JSON.stringify(result, undefined, 2)}\n`);
  if (out !== undefined)
    process.stderr.write(`wrote ${writeKpiResult(out, result)}\n`);
  if (
    result.blocked !== undefined ||
    result.budgets.some(({ within }) => !within)
  )
    process.exitCode = 1;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
