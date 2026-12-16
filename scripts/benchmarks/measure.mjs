import { Buffer } from "node:buffer";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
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

import { auditTrail } from "./audit-trail.mjs";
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
  cli,
  createSession,
  crowdedHost,
  forget,
  guard,
  LOAD_LIMIT_OFF,
  memoryOf,
  messageOf,
  readyNode,
  recordTime,
  sendTurn,
  sessionFailure,
  setUp,
  signalNode,
  startDocumented,
  startNode,
  stopSession,
  tearDown,
  TEST_MODE,
  textAt,
} from "./measure-node.mjs";
import {
  at,
  cannotDrive,
  driveFlow,
  NO_LOAD_LIMIT,
  removeFolders,
  REPOSITORY_ROOT,
  stopNode,
  StoryFailure,
  storyStep,
  withinTime,
} from "./onboarding-drive.mjs";
import { packBuild } from "./packed-build.mjs";
import { providerConnect } from "./provider-connect.mjs";
import { assertSandboxed } from "./sandbox.mjs";

/**
 * Measures a story's KPI unattended and prints one `maia.bench.kpi/v1`
 * result (`kpi-result.mjs`). Each Node it starts has its own throwaway root
 * (`measure-node.mjs`). Apart from `install`, a KPI runs this checkout's
 * build against the stand-in agent of `apps/web/e2e/codex-driver.ts`, which
 * leaves the model's time out: the number measures Maia's own time. With
 * `--from <dist-tag or version>`, it runs the published packages instead,
 * installed from the registry into a sandbox, with the same stand-in.
 *
 *   node scripts/benchmarks/measure.mjs <kpi> [--from <spec>] [--runs <n>] [--warmup <n>] [--sessions 0,1,10,16] [--idle-seconds <n>] [--out <folder>]
 *
 * @typedef {import("./kpi-result.mjs").Series} Series
 * @typedef {import("./kpi-result.mjs").BudgetRule} BudgetRule
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").Product} Product
 * @typedef {import("./measure-node.mjs").Ready} Ready
 * @typedef {import("./measure-node.mjs").RunningNode} RunningNode
 * @typedef {import("./onboarding-drive.mjs").Fixture} Fixture
 * @typedef {(options: import("./onboarding-drive.mjs").DriveOptions) => Promise<import("./onboarding-drive.mjs").DriveResult>} Drive the onboarding drive, or a test's stand-in for it
 * @typedef {Readonly<{ from?: string; idleSeconds: number; product?: Product; runs: number; sessions: ReadonlyArray<number>; warmup: number }>} Options `from` and `product`: the published packages a run installed and drives (`--from`)
 * @typedef {import("./kpi-result.mjs").Harness} Harness
 * @typedef {{ blocked?: string; executor: string; failed?: string; harnesses?: Harness[]; loads: number[]; notes: string[]; series: Series[]; settings: string[] }} Measured `failed` when a step the story judges went wrong, `blocked` when the run could not judge it; `settings` each one a user's default Node does not have
 * @typedef {Readonly<{ budgets: ReadonlyArray<BudgetRule>; measure: (options: Options) => Promise<Measured>; runs: number; warmup: number }>} Kpi
 * @typedef {Readonly<{ id: string; kpi: Kpi; options: Options; out: string | undefined }>} Parsed a command line's KPI and options
 * @typedef {Readonly<{ fixture: Guarded; install: NodeJS.ProcessEnv; pnpmHome: string }>} Where the folders and environments of one install run
 */

const STAND_IN = "codex-cli (stand-in agent)";
const KUMQUAT = "Reply with the single word kumquat.";
const FIRST_MESSAGE = "Describe this repository in five lines.";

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
 * One start-and-send run, as the story has it: a new Session with a first
 * message, then a second message asking for the word kumquat, whose reply
 * must name it. Resolves with the times from `maia session create` to the
 * first answer and to the kumquat reply.
 * @param {Ready} ready
 */
const sendOnce = async (ready) => {
  const began = Date.now();
  const { session } = await createSession(ready, FIRST_MESSAGE);
  const first = await storyStep(
    "the first answer",
    recordTime(ready.fixture, session, answerOf()),
  );
  const turn = await sendTurn(ready.fixture, session, { text: KUMQUAT });
  const replied = await storyStep(
    "a reply naming kumquat",
    recordTime(
      ready.fixture,
      session,
      answerOf(turn, (text) => /\bkumquat\b/iu.test(text)),
    ),
  );
  await stopSession(ready.fixture, session);
  return { first: first - began, replied: replied - began };
};

/**
 * KPI 2: a new Session with a first message, then a second message whose
 * reply must name kumquat. The clock starts as `maia session create` spawns
 * and stops at the `recordedAt` of the first answer (`first-answer`) and of
 * the kumquat reply (`kumquat-reply`, the whole story). Warm-up Sessions do
 * not count.
 * @param {Options} options @returns {Promise<Measured>}
 */
const startAndSend = async ({ product, runs, warmup }) => {
  const ready = await readyNode({ ...productOf(product), warm: true });
  const loads = /** @type {number[]} */ ([]);
  try {
    const samples = await repeat(warmup + runs, () => {
      loads.push(load1());
      return sendOnce(ready);
    });
    const counted = samples.slice(warmup);
    const notes = [
      ...ready.notes,
      "each run opens a new Session on the same Node, sends it a second message and stops it once that has its reply",
    ];
    return {
      executor: STAND_IN,
      loads,
      notes,
      series: [
        seriesOf("first-answer", "ms", pick(counted, "first")),
        seriesOf("kumquat-reply", "ms", pick(counted, "replied")),
      ],
      settings: ready.settings,
    };
  } finally {
    await tearDown(ready.fixture, ready.node);
  }
};

/** The options of `readyNode` for an installed build. @param {Product | undefined} product */
const productOf = (product) => (product === undefined ? {} : { product });

/**
 * Sends a message to a Session whose turn still runs, so the Node queues it.
 * @param {Guarded} fixture @param {string} session @param {string} text
 */
const queueMessage = (fixture, session, text) =>
  cli(
    fixture,
    ["session", "turn", "send", "--session", session, "--prompt-stdin"],
    text,
  );

/**
 * One restart of the Node under a Session at work, the story's fault: a
 * turn runs (the stand-in's 20-second `Wait:`), a second message waits in
 * the queue behind it, and the Node gets SIGTERM (a restart, which it must
 * answer by draining) or SIGKILL with every descendant (a crash, the agent
 * included). `maia node start` brings it back. After a crash the running
 * turn must finish by itself; after either, the queued message must get
 * its answer. Every step of that fails the story when it goes wrong.
 * Resolves with the time from `maia node start` to the Node's ready answer
 * and to the queued message's answer.
 * @param {{ node?: RunningNode }} state @param {Readonly<{ fixture: Guarded; session: string; signal: "SIGKILL" | "SIGTERM" }>} target @param {number} index
 * @returns {Promise<{ back: number; ready: number }>}
 */
const restartOnce = async (state, { fixture, session, signal }, index) => {
  const pending = await queueBehindWork(fixture, session, String(index + 1));
  const { node } = state;
  if (node !== undefined) {
    await storyStep(`stopping on ${signal}`, signalNode(node, signal));
    forget(fixture, node.pid);
  }
  state.node = undefined;
  const restarted = await storyStep(
    `maia node start after ${signal}`,
    startDocumented(fixture),
  );
  state.node = restarted;
  const ready = Date.now() - restarted.spawnedAt;
  const answered = await backToWork(fixture, session, { ...pending, signal });
  return { back: Math.max(answered - restarted.spawnedAt, ready), ready };
};

/**
 * Starts a working turn (the stand-in's 20-second `Wait:`) and, once it has
 * its first record, queues a message behind it.
 * @param {Guarded} fixture @param {string} session @param {string} run
 * @returns {Promise<{ queued: string; working: string }>}
 */
const queueBehindWork = async (fixture, session, run) => {
  const working = await sendTurn(fixture, session, {
    text: `Wait: keep working, run ${run}.`,
  });
  await recordTime(
    fixture,
    session,
    (record) => at(record, ["turnId"]) === working,
  );
  const queued = `Reply with the word kumquat, run ${run}.`;
  await storyStep("queueing a message", queueMessage(fixture, session, queued));
  return { queued, working };
};

/**
 * The Session after the Node came back: not failed, the killed turn
 * finished by itself after a crash, and the queued message answered.
 * Resolves with the `recordedAt` of that answer.
 * @param {Guarded} fixture @param {string} session
 * @param {Readonly<{ queued: string; signal: "SIGKILL" | "SIGTERM"; working: string }>} pending
 */
const backToWork = async (fixture, session, { queued, signal, working }) => {
  const failure = await sessionFailure(fixture, session);
  if (failure !== undefined)
    throw new StoryFailure(
      `after ${signal} the Session came back failed: ${failure}`,
    );
  if (signal === "SIGKILL")
    await storyStep(
      "the killed turn finishing by itself",
      recordTime(fixture, session, answerOf(working)),
    );
  return storyStep(
    "the queued message's answer",
    recordTime(
      fixture,
      session,
      answerOf(undefined, (text) => text.includes(queued)),
    ),
  );
};

/** The note for how the Node stops. @param {"SIGKILL" | "SIGTERM"} signal */
const stopNote = (signal) =>
  signal === "SIGKILL"
    ? "the Node and every descendant, the agent included, get SIGKILL in the middle of a turn, with a message queued behind it; maia node start brings it back"
    : "the Node gets SIGTERM in the middle of a turn, with a message queued behind it, and drains; maia node start brings it back";

/**
 * KPI 3: back to work after the Node restarts (SIGTERM) or crashes (SIGKILL
 * to it and every descendant) in the middle of a turn (`restartOnce`). The
 * clock starts as `maia node start` spawns and stops at the `recordedAt` of
 * the answer to the message queued before the stop (`back-to-work`), or at
 * the Node's ready answer when that came first; `node-ready` runs to the
 * ready answer.
 * @param {"SIGKILL" | "SIGTERM"} signal @returns {(options: Options) => Promise<Measured>}
 */
const resumeAfter =
  (signal) =>
  async ({ product, runs }) => {
    const ready = await readyNode({ ...productOf(product), warm: true });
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
      return {
        executor: STAND_IN,
        loads,
        notes: [...ready.notes, stopNote(signal)],
        series: [
          seriesOf("back-to-work", "ms", pick(samples, "back")),
          seriesOf("node-ready", "ms", pick(samples, "ready")),
        ],
        settings: ready.settings,
      };
    } finally {
      await tearDown(ready.fixture, state.node);
    }
  };

/**
 * One idle-footprint run: `count` answered Sessions, `idleSeconds` of quiet,
 * then the PSS of the Node and of the Node with every descendant; a Node
 * that ended during the wait throws, which blocks its count.
 * @param {number} count @param {Options} options @param {Readonly<{ notes: string[]; settings: string[] }>} context
 */
const idleOnce = async (
  count,
  { idleSeconds, product },
  { notes, settings },
) => {
  const ready = await readyNode({
    ...productOf(product),
    warm: true,
    wide: true,
  });
  notes.push(...ready.notes);
  settings.push(...ready.settings);
  try {
    await repeat(count, () => answeredSession(ready));
    await sleep(idleSeconds * 1000);
    return memoryOf(ready.node.pid, ready.fixture.root);
  } finally {
    await tearDown(ready.fixture, ready.node);
  }
};

/**
 * One count's two series, or the reason the Node refused that count of idle
 * Sessions. A count above a refused one gets skipped.
 * @param {number} count @param {Options} options
 * @param {Readonly<{ blocked: string[]; loads: number[]; notes: string[]; settings: string[] }>} context
 * @returns {Promise<Series[]>}
 */
const idleCount = async (count, options, context) => {
  if (context.blocked.length > 0) return [];
  try {
    const samples = await repeat(options.runs, () => {
      context.loads.push(load1());
      return idleOnce(count, options, context);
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
    settings: /** @type {string[]} */ ([]),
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
    settings: [...new Set(context.settings)],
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
  const seen = await storyStep(
    "the answer to the steer",
    recordTime(
      ready.fixture,
      session,
      answerOf(undefined, (text) => text.startsWith(`Steered: ${words}`)),
    ),
  );
  await stopSession(ready.fixture, session);
  return seen - began;
};

/** KPI 5: a steer to the agent's answer to the steer. @param {Options} options @returns {Promise<Measured>} */
const steer = async ({ product, runs, warmup }) => {
  const ready = await readyNode({ ...productOf(product), warm: true });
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
      settings: ready.settings,
    };
  } finally {
    await tearDown(ready.fixture, ready.node);
  }
};

/**
 * A judged check of the self-setup story: a refusal fails the story, in
 * the check's own words.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} arguments_ @param {string} [input]
 */
const judgedCli = (fixture, arguments_, input) =>
  cli(fixture, arguments_, input).catch((/** @type {unknown} */ error) => {
    throw new StoryFailure(messageOf(error));
  });

/**
 * One self-setup run on a fresh root whose Node was never configured:
 * `maia node start` and `maia setup --yes` (`readyNode`), then `maia
 * doctor` and `maia project list`, each with standard input closed and no
 * terminal. A failing setup check or no Project fails the story. Resolves
 * with the milliseconds from the fresh root to the Project list and the
 * settings the run needed.
 * @param {Product | undefined} product
 * @returns {Promise<{ ms: number; settings: ReadonlyArray<string> }>}
 */
const selfSetupOnce = async (product) => {
  const began = Date.now();
  const ready = await readyNode(productOf(product));
  try {
    const doctor = await judgedCli(ready.fixture, ["doctor"]);
    if (at(doctor, ["ok"]) !== true)
      throw new StoryFailure(
        `maia doctor reported a failing check: ${JSON.stringify(doctor).slice(0, 400)}`,
      );
    const projects = at(await judgedCli(ready.fixture, ["project", "list"]), [
      "items",
    ]);
    if (!Array.isArray(projects) || projects.length === 0)
      throw new StoryFailure(
        "maia project list named no Project after maia setup --yes",
      );
    return { ms: Date.now() - began, settings: ready.settings };
  } finally {
    await tearDown(ready.fixture, ready.node);
  }
};

/**
 * The self-setup KPI: `runs` runs, each on its own fresh root
 * (`selfSetupOnce`), with the stand-in as the host's signed-in agent.
 * @param {Options} options @returns {Promise<Measured>}
 */
const selfSetup = async ({ product, runs }) => {
  const loads = /** @type {number[]} */ ([]);
  const samples = await repeat(runs, () => {
    loads.push(load1());
    return selfSetupOnce(product);
  });
  return {
    executor: STAND_IN,
    loads,
    notes: [
      "each run is a fresh root whose Node was never configured; maia node start, maia setup --yes, maia doctor and maia project list run with standard input closed and no terminal",
      "the clock runs from writing the fresh root to the Project list",
    ],
    series: [seriesOf("setup", "ms", pick(samples, "ms"))],
    settings: [...new Set(samples.flatMap(({ settings }) => settings))],
  };
};

const VERIFIERS = join(REPOSITORY_ROOT, "scripts/benchmarks/stories/verifiers");

/**
 * Runs a story's verifier against a fixture's Node, through the fixture's
 * CLI (`MAIA_BENCH_CLI`). Resolves with its reason when it does not pass,
 * none when it does.
 * @param {Guarded} fixture @param {string} id
 * @returns {Promise<string[]>}
 */
const verifierFailures = async (fixture, id) => {
  const child = spawn(process.execPath, [join(VERIFIERS, `${id}.mjs`)], {
    cwd: fixture.repository,
    env: fixture.environment,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const output = child.stdout.toArray();
  /** @type {Promise<number | null>} */
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  const code = await withinTime(exited, `the ${id} verifier`, () =>
    child.kill("SIGKILL"),
  );
  if (code === 0) return [];
  const line = Buffer.concat(await output)
    .toString("utf8")
    .trim();
  try {
    return [String(at(JSON.parse(line.split("\n").at(-1) ?? ""), ["reason"]))];
  } catch {
    return [`the ${id} verifier exited ${String(code)}: ${line.slice(0, 200)}`];
  }
};

/** A turn's state, or "" while the Node does not show it. @param {Guarded} fixture @param {string} turn */
const turnState = (fixture, turn) =>
  cli(fixture, ["session", "turn", "show", turn]).then(
    (shown) => String(at(shown, ["turn", "state"])),
    () => "",
  );

const ENDED_TURN = new Set(["cancelled", "failed", "rejected"]);

/**
 * Whether a turn completes before `deadline`: once it has ended another
 * way, or the deadline passed, it did not.
 * @param {Guarded} fixture @param {string} turn @param {number} deadline
 * @returns {Promise<boolean>}
 */
const completesBefore = async (fixture, turn, deadline) => {
  const state = await turnState(fixture, turn);
  if (state === "completed") return true;
  if (ENDED_TURN.has(state) || Date.now() > deadline) return false;
  await sleep(1000);
  return completesBefore(fixture, turn, deadline);
};

/**
 * The restored Node must launch no agent before a person approves its
 * executable there: the Node refuses a message to the restored Session,
 * or its turn does not complete within 30 seconds; and it refuses a read
 * of the agent's own transcript, which the approved agent alone reads.
 * Resolves with the failures.
 * @param {Guarded} fixture @param {string} session
 * @returns {Promise<string[]>}
 */
const unapprovedRun = async (fixture, session) => {
  const read = await cli(fixture, ["session", "history", "read", session]).then(
    () => [
      "the restored Node read the agent's transcript before a person approved its executable there",
    ],
    () => [],
  );
  const turn = await sendTurn(fixture, session, { text: KUMQUAT }).catch(
    () => "",
  );
  const ran =
    turn !== "" && (await completesBefore(fixture, turn, Date.now() + 30_000));
  return [
    ...read,
    ...(ran
      ? [
          "an agent ran on the restored Node before a person approved its executable there",
        ]
      : []),
  ];
};

/**
 * `maia integration remove codex`, the first step of the documented
 * approval; a remove that settles `cleanup_unknown` again restarts the Node
 * and removes once more, as the backup page says.
 * @param {Guarded} fixture @param {() => Promise<void>} restart
 */
const removeApproval = async (fixture, restart) => {
  const removed = await judgedCli(fixture, ["integration", "remove", "codex"]);
  if (at(removed, ["outcome"]) !== "cleanup_unknown") return;
  await restart();
  await judgedCli(fixture, ["integration", "remove", "codex"]);
};

/**
 * The approval the backup page names after a restore onto another profile:
 * `maia integration remove codex`, `plan codex`, then `apply codex`.
 * Resolves with the failure, if any.
 * @param {Guarded} fixture @param {() => Promise<void>} restart
 * @returns {Promise<string[]>}
 */
const reapproval = async (fixture, restart) => {
  try {
    await removeApproval(fixture, restart);
    const planned = await judgedCli(fixture, ["integration", "plan", "codex"]);
    const plan = textAt(planned, ["plan", "planId"]);
    await judgedCli(fixture, ["integration", "apply", "codex", "--plan", plan]);
    return [];
  } catch (error) {
    return [`the approval: ${messageOf(error)}`];
  }
};

/**
 * A message the restored Session answers. Resolves with the failure, if
 * any.
 * @param {Guarded} fixture @param {string} session
 * @returns {Promise<string[]>}
 */
const answerAfterApproval = async (fixture, session) => {
  try {
    const turn = await sendTurn(fixture, session, { text: KUMQUAT });
    await recordTime(fixture, session, answerOf(turn));
    return [];
  } catch (error) {
    return [`after the approval: ${messageOf(error)}`];
  }
};

/**
 * The records the restored store holds, read before any approval: the
 * Session, and its events with the finished turn's `turn.completed`.
 * @param {Guarded} fixture @param {string} session
 * @returns {Promise<string[]>}
 */
const storeRecords = async (fixture, session) => {
  await judgedCli(fixture, ["session", "show", session]);
  return cli(fixture, [
    "session",
    "events",
    "list",
    "--session",
    session,
    "--limit",
    "32",
  ]).then(
    (listed) => {
      const items = at(listed, ["items"]);
      return Array.isArray(items) &&
        items.some((item) => at(item, ["eventType"]) === "turn.completed")
        ? []
        : [`${session} lost its finished turn`];
    },
    (/** @type {unknown} */ error) => [
      `the events before the approval: ${messageOf(error)}`,
    ],
  );
};

/**
 * Carries the agent's account folder from one profile to the other, as
 * two profiles of one user share it: the stand-in keeps its threads beside
 * its executable, where Codex keeps them in its home folder.
 * @param {string} from Node A's root @param {string} to Node B's root
 */
const carryAccountFolder = async (from, to) => {
  const names = await readdir(join(from, "bin"));
  await Promise.all(
    names
      .filter((name) => name.startsWith("thread-") || name === "codex-counter")
      .map((name) => copyFile(join(from, "bin", name), join(to, "bin", name))),
  );
};

/**
 * The checks on the restored Node, in the order the backup page gives
 * them, each judged on its own so one run names every broken promise: the
 * store's own records read back before any approval, no agent runs and no
 * transcript reads before it, the documented approval succeeds, the
 * story's verifier then passes (events and transcript), and the Session
 * answers. Resolves with the milliseconds from `began` to the verifier's
 * verdict.
 * @param {Readonly<{ a: Guarded; b: Guarded }>} fixtures
 * @param {Readonly<{ began: number; restart: () => Promise<void>; session: string }>} restored
 */
const judgeRestored = async ({ a, b }, { began, restart, session }) => {
  const failures = [
    ...(await storeRecords(b, session)),
    ...(await unapprovedRun(b, session)),
    ...(await reapproval(b, restart)),
  ];
  await carryAccountFolder(a.root, b.root);
  failures.push(...(await verifierFailures(b, "backup-and-restore")));
  const ms = Date.now() - began;
  failures.push(...(await answerAfterApproval(b, session)));
  if (failures.length > 0) throw new StoryFailure(failures.join("; "));
  return ms;
};

/**
 * Node A answers a first message, then starts a working turn (the
 * stand-in's 20-second `Wait:`) and, while the agent works, takes an
 * online snapshot into its root. Node A keeps running, as the profile
 * that took a backup does. Resolves with the Session, the snapshot's path
 * and when the snapshot began.
 * @param {Ready} a
 */
const snapshotOnA = async (a) => {
  const { session, turn } = await createSession(a, KUMQUAT);
  await storyStep(
    "the first answer on Node A",
    recordTime(a.fixture, session, answerOf(turn)),
  );
  const working = await sendTurn(a.fixture, session, {
    text: "Wait: keep working while the snapshot runs.",
  });
  await recordTime(
    a.fixture,
    session,
    (record) => at(record, ["turnId"]) === working,
  );
  const path = join(a.fixture.root, "node.maia-snapshot");
  const began = Date.now();
  await judgedCli(a.fixture, ["node", "snapshot", "create", "--out", path]);
  return { began, path, session };
};

/**
 * A restart of Node B by the PID it runs as, keeping `nodes.b` current so
 * a failure stops the right Node.
 * @param {Guarded} fixture @param {{ b?: RunningNode }} nodes
 */
const restarter = (fixture, nodes) => async () => {
  const running = nodes.b;
  nodes.b = undefined;
  if (running !== undefined) {
    await stopNode(running.pid);
    forget(fixture, running.pid);
  }
  nodes.b = await startDocumented(fixture);
};

/**
 * One backup-and-restore run: Node A takes the snapshot (`snapshotOnA`);
 * Node B, on its own root and profile, restores it with `--yes` and starts
 * again (`judgeRestored`). Resolves with the milliseconds from the
 * snapshot to the verifier's verdict, and the settings both Nodes needed.
 * @param {Product | undefined} product
 * @returns {Promise<{ ms: number; settings: ReadonlyArray<string> }>}
 */
const backupOnce = async (product) => {
  const a = await readyNode(productOf(product));
  /** @type {{ b?: RunningNode }} */
  const nodes = {};
  /** @type {Ready[]} */
  const restoring = [];
  try {
    const { began, path, session } = await snapshotOnA(a);
    const b = await readyNode(productOf(product));
    restoring.push(b);
    nodes.b = b.node;
    await judgedCli(b.fixture, ["node", "snapshot", "restore", path, "--yes"]);
    const restart = restarter(b.fixture, nodes);
    await restart();
    const fixtures = { a: a.fixture, b: b.fixture };
    const ms = await judgeRestored(fixtures, { began, restart, session });
    return { ms, settings: [...new Set([...a.settings, ...b.settings])] };
  } finally {
    await Promise.all(
      restoring.map(({ fixture }) => tearDown(fixture, nodes.b)),
    );
    await tearDown(a.fixture, a.node);
  }
};

/**
 * The backup-and-restore KPI: `runs` runs, each on two fresh roots
 * (`backupOnce`), with the stand-in as each profile's signed-in agent.
 * @param {Options} options @returns {Promise<Measured>}
 */
const backupAndRestore = async ({ product, runs }) => {
  const loads = /** @type {number[]} */ ([]);
  const samples = await repeat(runs, () => {
    loads.push(load1());
    return backupOnce(product);
  });
  return {
    executor: STAND_IN,
    loads,
    notes: [
      "Node A answers a first message, then takes an online snapshot while the agent works on a second, and keeps running; Node B, on its own root and profile, restores it with --yes and starts again",
      "on Node B, before any approval, the Session and its events with turn.completed must read back, and the agent's transcript and a new turn must stay refused; after maia integration remove, plan and apply codex, and with the agent's account folder carried over, the story's verifier must pass and the Session must answer",
      "the clock runs from the snapshot to the verifier's verdict on Node B",
    ],
    series: [seriesOf("restore", "ms", pick(samples, "ms"))],
    settings: [...new Set(samples.flatMap(({ settings }) => settings))],
  };
};

/** Node B's private-network listener: a loopback-range address, so two Nodes pair on one host. */
const REACH_ADDRESS = "127.0.0.2";

/** A free port on the reach address. @returns {Promise<number>} */
const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, REACH_ADDRESS, () => {
      const address = server.address();
      server.close(() => {
        resolve(
          typeof address === "object" && address !== null ? address.port : 0,
        );
      });
    });
  });

/**
 * Pairs Node A's CLI with Node B as the pairing page says: B listens on a
 * private address (`maia node reach enable`) and mints an operator code
 * (`maia node pair`); A redeems it under the name `node-b`.
 * @param {Guarded} a @param {Guarded} b
 */
const pairNodes = async (a, b) => {
  const origin = `${REACH_ADDRESS}:${String(await freePort())}`;
  await judgedCli(b, ["node", "reach", "enable", origin, "--yes"]);
  const pairing = await judgedCli(b, [
    "node",
    "pair",
    "--role",
    "operator",
    "--yes",
  ]);
  const redeem = ["node", "pair", "redeem", `http://${origin}`];
  const names = ["--client", "node-a", "--name", "node-b", "--code-stdin"];
  await judgedCli(a, [...redeem, ...names], `${textAt(pairing, ["code"])}\n`);
};

/**
 * Node A's CLI pairs with Node B (`pairNodes`) and starts a Session there
 * with `--node node-b`; the story's verifier, run through A's CLI, must
 * see both Nodes answer and the remote Session finish its turn. Resolves
 * with the milliseconds from the Session's creation to its answer on B.
 * @param {Ready} a @param {Ready} b
 */
const driveRemote = async (a, b) => {
  await pairNodes(a.fixture, b.fixture);
  const began = Date.now();
  const created = await judgedCli(a.fixture, [
    "--node",
    "node-b",
    "session",
    "create",
    "--project",
    b.project,
    ...b.placement,
    "--harness",
    "codex-cli",
    "--text",
    KUMQUAT,
  ]);
  const session = textAt(created, ["items", "0", "sessionId"]);
  const answered = await storyStep(
    "the answer on Node B",
    recordTime(b.fixture, session, answerOf()),
  );
  const failures = await verifierFailures(a.fixture, "remote-node");
  if (failures.length > 0) throw new StoryFailure(failures.join("; "));
  return answered - began;
};

/**
 * One remote-node run on two fresh roots (`driveRemote`). Resolves with
 * its time and the settings both Nodes needed.
 * @param {Product | undefined} product
 * @returns {Promise<{ ms: number; settings: ReadonlyArray<string> }>}
 */
const remoteOnce = async (product) => {
  /** @type {Ready[]} */
  const ready = [];
  try {
    ready.push(await readyNode(productOf(product)));
    ready.push(await readyNode(productOf(product)));
    const [a, b] = /** @type {[Ready, Ready]} */ (ready);
    const ms = await driveRemote(a, b);
    return { ms, settings: [...new Set([...a.settings, ...b.settings])] };
  } finally {
    await Promise.all(
      ready.map(({ fixture, node }) => tearDown(fixture, node)),
    );
  }
};

/**
 * The remote-node KPI: `runs` runs, each on two fresh roots (`remoteOnce`).
 * @param {Options} options @returns {Promise<Measured>}
 */
const remoteNode = async ({ product, runs }) => {
  const loads = /** @type {number[]} */ ([]);
  const samples = await repeat(runs, () => {
    loads.push(load1());
    return remoteOnce(product);
  });
  return {
    executor: STAND_IN,
    loads,
    notes: [
      `Node B is a second profile on this host; it listens on ${REACH_ADDRESS}, a loopback-range private address, and Node A's CLI pairs with it as an operator, with no SSH`,
      "Node A's CLI starts a Session on Node B with --node node-b; the story's verifier, through Node A's CLI, must see both Nodes reachable and the remote Session done",
      "the clock runs from maia session create to the answer's recordedAt on Node B",
    ],
    series: [seriesOf("remote-answer", "ms", pick(samples, "ms"))],
    settings: [...new Set(samples.flatMap(({ settings }) => settings))],
  };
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
    ["npm_config_cache"]: join(root, "data", "npm"),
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

/**
 * The quick start's install lines for the published `@maiaos/cli` and
 * `@maiaos/node` at `spec`, a dist-tag or a version: `before` runs ahead of
 * the clock, `lines` on it. pnpm's release-age wait is off, so a canary
 * younger than that wait installs.
 * @param {string} spec
 * @returns {Readonly<{ before: ReadonlyArray<ReadonlyArray<string>>; lines: ReadonlyArray<ReadonlyArray<string>> }>}
 */
export const registryInstallPlan = (spec) => ({
  before: [["pnpm", "config", "set", "minimum-release-age", "0", "--global"]],
  lines: [
    [
      "pnpm",
      "config",
      "set",
      "package-import-method",
      "clone-or-copy",
      "--global",
    ],
    ["pnpm", "add", "-g", `@maiaos/cli@${spec}`, `@maiaos/node@${spec}`],
  ],
});

/**
 * The quick start's install lines into `pnpmHome`; resolves with their
 * seconds and what `maia version` printed.
 * @param {Readonly<{ install: NodeJS.ProcessEnv; pnpmHome: string; root: string }>} where @param {string} spec
 */
const installLines = ({ install, pnpmHome, root }, spec) => {
  /** @param {ReadonlyArray<string>} line */
  const run = ([command = "", ...arguments_]) =>
    timed({ arguments: arguments_, command, environment: install, root });
  const plan = registryInstallPlan(spec);
  plan.before.forEach(run);
  const ran = [
    ...plan.lines.map(run),
    run([join(pnpmHome, "bin", "maia"), "version"]),
  ];
  const total = ran.reduce((sum, line) => sum + line.seconds, 0);
  return {
    seconds: Math.round(total * 1000) / 1000,
    version: ran.at(-1)?.stdout.trim().split("\n")[0] ?? "unknown",
  };
};

/**
 * The exact version of `@maiaos/cli` that a dist-tag names now, or the
 * version given: both packages then install at it, so a publish that has
 * moved one tag and not yet the other cannot pair two builds.
 * @param {Readonly<{ install: NodeJS.ProcessEnv; root: string }>} where @param {string} spec
 */
const resolvedVersion = ({ install, root }, spec) => {
  const { stdout } = timed({
    arguments: ["view", `@maiaos/cli@${spec}`, "version"],
    command: "pnpm",
    environment: install,
    root,
  });
  const version = versionIn(stdout);
  if (version === undefined)
    throw new Error(`the registry has no @maiaos/cli at ${spec}`);
  return version;
};

/**
 * What `--from` installed: the programs a run drives and what the result
 * records, the spec asked for, both package versions and the commit the CLI
 * reports.
 * @typedef {Readonly<{ product: Product; record: Readonly<{ commit: string; from: string; versions: Readonly<{ cli: string; node: string }> }>; remove: () => Promise<void> }>} Installed
 */

/** A version in a program's output. @param {string} text */
export const versionIn = (text) =>
  /\b\d+\.\d+\.\d+(?:-[\w.]+)?\b/u.exec(text)?.[0];

/**
 * The installed CLI's version and commit, and the Node's version, which
 * must match the CLI's.
 * @param {Product} product @param {NodeJS.ProcessEnv} environment @param {string} root
 */
const installedVersions = (product, environment, root) => {
  /** @param {string} command @param {ReadonlyArray<string>} arguments_ */
  const output = (command, arguments_) =>
    timed({ arguments: arguments_, command, environment, root }).stdout;
  const shown = JSON.parse(output(product.cli, ["--json", "version"]));
  const cli = String(at(shown, ["result", "version"]));
  const commit = String(at(shown, ["result", "commit"]));
  const node = versionIn(output(product.node, ["--version"])) ?? "unknown";
  if (node !== cli)
    throw new Error(
      `the installed @maiaos/node ${node} is not the installed @maiaos/cli ${cli}`,
    );
  return { commit, versions: { cli, node } };
};

/**
 * Makes the install's folders, once its environment names none outside the
 * root (`assertSandboxed`).
 * @param {NodeJS.ProcessEnv} install @param {string} root
 */
const sandboxFolders = async (install, root) => {
  assertSandboxed(install, root);
  await Promise.all(
    ["home", "pnpm", "config", "data", "state"].map((name) =>
      mkdir(join(root, name), { mode: 0o700 }),
    ),
  );
};

/**
 * Installs the published CLI and Node at the version `spec` names with the
 * quick start's lines into a fresh sandbox, a temporary root that holds HOME, the pnpm
 * home and store, the npm cache and every XDG folder (`assertSandboxed`).
 * An interrupt removes it, as `remove` does.
 * @param {string} spec @returns {Promise<Installed>}
 */
export const installProduct = async (spec) => {
  const root = await realpath(
    await mkdtemp(join(nodeRootFolder(), "maia-install-")),
  );
  const { install } = installEnvironments(root, process.env);
  const pnpmHome = join(root, "pnpm");
  const fixture = guard({
    bin: pnpmHome,
    environment: install,
    repository: root,
    root,
  });
  const remove = () => tearDown(fixture);
  try {
    await sandboxFolders(install, root);
    const where = { install, pnpmHome, root };
    installLines(where, resolvedVersion(where, spec));
    const product = {
      cli: join(pnpmHome, "bin", "maia"),
      node: join(pnpmHome, "bin", "maia-node"),
    };
    const installed = installedVersions(product, install, root);
    return { product, record: { ...installed, from: spec }, remove };
  } catch (error) {
    await remove();
    throw error;
  }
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
  const settings = `[node]\n${NO_LOAD_LIMIT}\n`;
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
    settings: [],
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
    const { seconds, version } = installLines(
      {
        install: where.install,
        pnpmHome: where.pnpmHome,
        root: where.fixture.root,
      },
      "canary",
    );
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
    settings: [LOAD_LIMIT_OFF],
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
 * One first run's sample and notes, or why it stopped (`stoppedBy`): a
 * typed line or the first answer that went wrong fails it. On a host whose
 * load has reached a default Node's limit (`crowdedHost`), the drive raises
 * that limit and its substitutions say so.
 * @param {import("./onboarding-drive.mjs").Install} install @param {Readonly<{ drive: Drive; notes: string[]; settings: string[] }>} context
 * @returns {Promise<{ blocked?: string; failed?: string; first?: number }>}
 */
const firstRunOnce = async (install, { drive, notes, settings }) => {
  try {
    const result = await drive({ headroom: !crowdedHost(), install });
    settings.push(...result.substitutions);
    notes.push(
      ...result.adaptations,
      ...result.substitutions,
      `a ${result.kind} run: the shell ran ${String(result.ran)} commands, the CLI asked ${String(result.prompts)} questions, answered y, in ${String(result.terminals)} terminal`,
    );
    return { first: result.firstAnswerMs };
  } catch (error) {
    return stoppedBy(error);
  }
};

/**
 * What the install line takes: this checkout's build packed into `folder`,
 * or with `from` the published CLI and Node at that spec.
 * @param {string | undefined} from @param {string} folder
 * @returns {Promise<ReadonlyMap<string, string>>}
 */
const packagesOf = async (from, folder) =>
  from === undefined
    ? packBuild(folder)
    : new Map(
        ["@maiaos/cli", "@maiaos/node"].map((id) => [id, `${id}@${from}`]),
      );

/**
 * The first run's opening notes and the settings each run of it has that a
 * user's default Node does not: this checkout's build runs in test mode.
 * The installed Node's config.toml keeps a user's defaults.
 * @param {string | undefined} from
 */
const firstRunContext = (from) => ({
  notes: [
    from === undefined
      ? "the install line takes this checkout's build, packed, in place of the published canary; every other package downloads into an empty pnpm store"
      : `the install line takes the published ${from}; every package downloads into an empty pnpm store`,
    "the install lines run the pnpm that runs the command, with a fresh HOME",
  ],
  settings: from === undefined ? [TEST_MODE] : [],
});

/**
 * KPI 1, the first run: this checkout's build, packed, goes on a fresh root
 * through the quick start's own lines, typed in order (the onboarding
 * drive), to the first answer of the stand-in agent. The clock starts at
 * the flow's first line and stops at the Node's `recordedAt` of the first
 * completed answer; the stand-in sends its answer whole, so its first token
 * arrives with it. Packing runs once, before every clock. With `from`, the
 * install line takes that published version instead of a packed build.
 * `drive` stands in for the onboarding drive in a test.
 * @param {Options} options @param {Drive} [drive] @returns {Promise<Measured>}
 */
export const firstRunFromPack = async ({ from, runs }, drive = driveFlow) => {
  const pnpm = pnpmOf(process.env);
  const folder = await realpath(
    await mkdtemp(join(nodeRootFolder(), "maia-first-run-")),
  );
  const loads = /** @type {number[]} */ ([]);
  const { notes, settings } = firstRunContext(from);
  try {
    const install = { packages: await packagesOf(from, folder), pnpm };
    const samples = await repeat(runs, () => {
      loads.push(load1());
      return firstRunOnce(install, { drive, notes, settings });
    });
    const [blocked] = defined(pick(samples, "blocked"));
    const [failed] = defined(pick(samples, "failed"));
    return {
      ...(blocked === undefined ? {} : { blocked }),
      executor: STAND_IN,
      ...(failed === undefined ? {} : { failed }),
      loads,
      notes: [...new Set(notes)],
      series: seriesIfAny("first-answer", "ms", pick(samples, "first")),
      settings: [...new Set(settings)],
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
  ["audit-trail"]: {
    budgets: [
      p95Of("audit-trail", "wallSeconds", { series: "audit", toUnit: MS }),
    ],
    measure: auditTrail,
    runs: 3,
    warmup: 0,
  },
  ["backup-and-restore"]: {
    budgets: [
      p95Of("backup-and-restore", "wallSeconds", {
        series: "restore",
        toUnit: MS,
      }),
    ],
    measure: backupAndRestore,
    runs: 1,
    warmup: 0,
  },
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
  ["remote-node"]: {
    budgets: [
      p95Of("remote-node", "wallSeconds", {
        series: "remote-answer",
        toUnit: MS,
      }),
    ],
    measure: remoteNode,
    runs: 3,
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
  ["self-setup"]: {
    budgets: [
      p95Of("self-setup", "wallSeconds", { series: "setup", toUnit: MS }),
    ],
    measure: selfSetup,
    runs: 3,
    warmup: 0,
  },
  ["start-and-send"]: {
    budgets: [
      p95Of("start-and-send", "wallSeconds", {
        series: "kumquat-reply",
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
export const valueAt = (rest, flag) => {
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

/** An npm dist-tag or version of the published packages, such as `canary` or `0.1.0-canary.1`. */
export const SPEC = /^[\da-z][\w.+-]*$/iu;

/**
 * The published packages `--from` names, or undefined without it. A spec
 * that is no dist-tag or version throws, and so does `--from` for
 * `install`, which installs the canary itself.
 * @param {string} id @param {ReadonlyArray<string>} rest
 */
const fromOf = (id, rest) => {
  const from = valueAt(rest, "--from");
  if (from === undefined) return;
  if (id === "install")
    throw new Error(
      "install installs the canary itself, so it takes no --from",
    );
  if (!SPEC.test(from))
    throw new Error(
      `--from takes an npm dist-tag or version, such as canary, not '${from}'`,
    );
  return from;
};

/**
 * The KPI and its options from the command line. An unknown KPI, a bad
 * number or `--from` spec, a flag without its value, or `--warmup` for a KPI
 * that runs no warm-up throws and names it.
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
  const from = fromOf(id, rest);
  return {
    id,
    kpi,
    options: {
      ...(from === undefined ? {} : { from }),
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
export const commitOf = () => {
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
 * Judges the measured series against the KPI's story budgets. A blocked or
 * failed result gets none: its series miss the runs that did not finish.
 * @param {Kpi} kpi @param {Measured} measured
 */
export const verdictsOf = async (kpi, measured) =>
  measured.blocked === undefined && measured.failed === undefined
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

/** A result's harness rows, cleaned, when the KPI has them. @param {Measured} measured */
const harnessesOf = ({ harnesses }) =>
  harnesses === undefined ? {} : { harnesses: harnesses.map(cleanHarness) };

/**
 * Why a story stopped: `failed` when a step it judges went wrong
 * (`StoryFailure`), else `blocked`, since the run could not judge it.
 * @param {unknown} error @returns {{ blocked?: string; failed?: string }}
 */
export const stoppedBy = (error) => {
  const reason = messageOf(error).slice(0, 600);
  return error instanceof StoryFailure
    ? { failed: reason }
    : { blocked: reason };
};

/**
 * The KPI's measurement, or one without a series when it threw
 * (`stoppedBy`).
 * @param {Promise<Measured>} measuring @returns {Promise<Measured>}
 */
export const settled = (measuring) =>
  measuring.catch((/** @type {unknown} */ error) => ({
    ...stoppedBy(error),
    executor: "not reached",
    loads: [load1()],
    notes: [],
    series: [],
    settings: [],
  }));

/**
 * A result's `blocked` or `failed` reason, without a fixture root or the
 * home folder in it.
 * @param {Measured} measured
 */
const outcomeFields = ({ blocked, failed }) => ({
  ...(blocked === undefined ? {} : { blocked: clean(blocked) }),
  ...(failed === undefined ? {} : { failed: clean(failed) }),
});

/**
 * The options with the installed build: its exact version, so `first-run`
 * installs what the other KPIs drive, and its programs.
 * @param {Options} options @param {Installed} [installed] @returns {Options}
 */
const withInstalled = (options, installed) =>
  installed === undefined
    ? options
    : {
        ...options,
        from: installed.record.versions.cli,
        product: installed.product,
      };

/**
 * Measures one parsed KPI and builds its result, judged against its stories'
 * budgets; a step that did not finish makes the result `blocked`, with no
 * verdict. With `installed`, the KPI drives those published packages, and
 * `first-run` installs their exact version, so every story of a run sees
 * one build; the result records them as `product`.
 * @param {ReadonlyArray<string>} argv @param {Parsed} parsed @param {Installed} [installed]
 */
export const measureParsed = async (argv, { id, kpi, options }, installed) => {
  const reason =
    id === "install" ? undefined : cannotDrive(installed === undefined);
  if (reason !== undefined) throw new Error(reason);
  const measuredAt = new Date().toISOString();
  const measured = await settled(
    kpi.measure(withInstalled(options, installed)),
  );
  return decodeKpiResult({
    ...outcomeFields(measured),
    budgets: await verdictsOf(kpi, measured),
    busyHost: measured.loads.some((load) => load > BUSY_LOAD),
    command: commandOf(argv),
    commit: commitOf(),
    environment: environmentOf(measured.loads),
    executor: measured.executor,
    ...harnessesOf(measured),
    kpi: id,
    measuredAt,
    notes: measured.notes.map(clean),
    ...(installed === undefined ? {} : { product: installed.record }),
    runs: options.runs,
    schema: KPI_SCHEMA,
    series: measured.series,
    settings: measured.settings.map(clean),
    story: id,
    warmup: options.warmup,
  });
};

/**
 * Measures one KPI from the command line. With `--from`, it first installs
 * those published packages into a sandbox (`installProduct`) and removes it
 * afterwards.
 * @param {ReadonlyArray<string>} argv
 */
export const measure = async (argv) => {
  const parsed = parseArguments(argv);
  const { from } = parsed.options;
  if (from === undefined) return measureParsed(argv, parsed);
  const installed = await installProduct(from);
  try {
    return await measureParsed(argv, parsed, installed);
  } finally {
    await installed.remove();
  }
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
    result.failed !== undefined ||
    result.budgets.some(({ within }) => !within)
  )
    process.exitCode = 1;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
