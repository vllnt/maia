import { spawn } from "node:child_process";
import console from "node:console";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import {
  initializeFixtureRepository,
  runCommand,
  runIsolatedGit,
} from "../../lib/process.mjs";
import { isDirectRun, repositoryRoot } from "../environment.mjs";

import { adoptProcess, loadState } from "./effects.mjs";
import {
  commitFile,
  createFixtureRepository,
  FAKE_APP,
  FAKE_BUILD_COMMAND,
} from "./fixtures/fixture-repo.mjs";
import { parseReadyRecord, shortName } from "./rules.mjs";

/**
 * Proves the self-build loop on a scratch copy: the follower builds the first
 * commit, swaps in a visible edit, rolls back a broken edit, and stops without
 * stopping the app. `--fake` swaps the Desktop build for a small stand-in so
 * the run works on any machine.
 *
 * Exit codes: 0 every step passed, 1 a step failed, 2 usage.
 *
 * @typedef {Readonly<{ fake: boolean; root: string; stepTimeoutMilliseconds: number }>} AcceptanceOptions
 * @typedef {Readonly<{ log: string; ready: string; releases: string; repo: string; state: string }>} Paths
 * @typedef {Readonly<{ child: import("node:child_process").ChildProcess; result: () => number | string | undefined }>} Follower
 * @typedef {Readonly<{ branch: string; breakApp: (repo: string) => string; changeScreen: (repo: string) => string; flags: ReadonlyArray<string>; prepare: (repo: string) => void }>} Scenario
 * @typedef {Readonly<{ follower: Follower; paths: Paths; scenario: Scenario; stepTimeoutMilliseconds: number }>} Context
 * @typedef {Readonly<{ name: string; run: (context: Context) => Promise<string> }>} Step
 * @typedef {Readonly<{ detail: string; name: string; seconds: number; status: "FAIL" | "PASS" | "SKIP" }>} StepResult
 * @typedef {Readonly<{ abort?: () => string | undefined; deadline: number }>} Limits
 */

const FOLLOWER = join(
  dirname(fileURLToPath(import.meta.url)),
  "desktop-follow.mjs",
);
const POLL_MILLISECONDS = 100;
const GRACE_MILLISECONDS = 10_000;
const REAL_BRANCH = "desktop-acceptance";
const REPORT = "desktop-follow-acceptance.json";
const USAGE =
  "Usage: node scripts/dev/desktop-follow/acceptance.mjs --root <new directory> [--fake] [--step-timeout <seconds>]";

class AcceptanceUsageError extends Error {}

/** @param {ReadonlyArray<string>} argv */
const readOptions = (argv) => {
  try {
    return parseArgs({
      args: [...argv],
      options: {
        fake: { type: "boolean" },
        root: { type: "string" },
        ["step-timeout"]: { type: "string" },
      },
    }).values;
  } catch (error) {
    throw new AcceptanceUsageError(
      error instanceof Error ? error.message : String(error),
    );
  }
};

/** @param {ReadonlyArray<string>} argv @returns {AcceptanceOptions} */
export const parseAcceptanceArguments = (argv) => {
  const values = readOptions(argv);
  const fake = values.fake === true;
  const { root } = values;
  if (root === undefined) {
    throw new AcceptanceUsageError("--root needs a directory.");
  }
  const seconds = Number(values["step-timeout"] ?? (fake ? 60 : 3600));
  if (!(seconds > 0)) {
    throw new AcceptanceUsageError(
      "--step-timeout needs a positive number of seconds.",
    );
  }
  if (existsSync(root) && readdirSync(root).length > 0) {
    throw new AcceptanceUsageError(
      `${root} is not empty; use a new directory.`,
    );
  }
  return { fake, root: resolve(root), stepTimeoutMilliseconds: seconds * 1000 };
};

/** @param {string} root @returns {Paths} */
const pathsOf = (root) => ({
  log: join(root, "follower.log"),
  ready: join(root, "state/ready.json"),
  releases: join(root, "state/releases"),
  repo: join(root, "repo"),
  state: join(root, "state/state.json"),
});

/**
 * Changes one file of the scratch copy and commits it.
 * @param {string} repo @param {string} path @param {(text: string) => string} change
 */
const editFile = (repo, path, change) => {
  const before = readFileSync(join(repo, path), "utf8");
  const after = change(before);
  if (after === before) throw new Error(`The edit changed nothing in ${path}.`);
  return commitFile(repo, path, after);
};

/** The committed HEAD of this checkout, copied to a scratch branch. @param {string} repo */
const cloneCheckout = (repo) => {
  const head = runIsolatedGit({
    arguments: ["rev-parse", "HEAD"],
    cwd: repositoryRoot,
  }).trim();
  const clone = ["clone", "--quiet", "--no-checkout"];
  runIsolatedGit({
    arguments: [...clone, repositoryRoot, repo],
    cwd: dirname(repo),
  });
  runIsolatedGit({
    arguments: ["checkout", "--quiet", "-b", REAL_BRANCH, head],
    cwd: repo,
  });
  initializeFixtureRepository(repo);
};

/** @type {Scenario} */
const FAKE = {
  branch: "main",
  breakApp: (repo) => commitFile(repo, "apps/web/boot-mode.txt", "hang\n"),
  changeScreen: (repo) =>
    commitFile(repo, "apps/web/screen.txt", "second screen\n"),
  flags: [
    "--build-command",
    FAKE_BUILD_COMMAND,
    "--app",
    FAKE_APP,
    "--interval",
    "0.2",
    "--ready-timeout",
    "5",
  ],
  prepare: (repo) => {
    createFixtureRepository(repo);
  },
};

/** The real Desktop: a visible window title, and a renderer that throws before it reports ready. @type {Scenario} */
const REAL = {
  branch: REAL_BRANCH,
  breakApp: (repo) =>
    editFile(repo, "apps/web/src/host/context/context.tsx", (text) =>
      text.replace(
        "if (page?.shell !== undefined) page.runtime.runFork(page.shell.reportReady);",
        'throw new Error("desktop-follow acceptance: deliberately broken edit");',
      ),
    ),
  changeScreen: (repo) =>
    editFile(repo, "apps/desktop/src-tauri/tauri.conf.json", (text) =>
      text.replace('"title": "Maia"', '"title": "Maia acceptance"'),
    ),
  flags: ["--interval", "10", "--ready-timeout", "120"],
  prepare: cloneCheckout,
};

/** @param {Context} context */
const readState = ({ paths }) => loadState(paths.state);

/** @param {Context} context */
const readReady = ({ paths }) => {
  try {
    return parseReadyRecord(readFileSync(paths.ready, "utf8"));
  } catch {
    return;
  }
};

/** @param {Context} context */
const readLog = ({ paths }) =>
  existsSync(paths.log) ? readFileSync(paths.log, "utf8") : "";

/** @param {number} pid */
const isRunning = (pid) => {
  const { stdout } = runCommand({
    arguments: ["-o", "stat=", "-p", String(pid)],
    command: "ps",
    cwd: "/",
    timeoutMilliseconds: 5000,
  });
  const status = stdout.trim();
  return status !== "" && !status.startsWith("Z");
};

/** @param {Follower} follower */
const followerFailure = ({ result }) => {
  const code = result();
  return code === undefined
    ? undefined
    : `the follower exited (${String(code)})`;
};

/** @param {number} milliseconds @returns {Limits} */
const within = (milliseconds) => ({ deadline: Date.now() + milliseconds });

/** A step's limits: its timeout, and the follower dying. @param {Context} context @returns {Limits} */
const limitsOf = (context) => ({
  ...within(context.stepTimeoutMilliseconds),
  abort: () => followerFailure(context.follower),
});

/**
 * Polls until `check` returns a value.
 * @template T
 * @param {string} what @param {() => T | undefined} check @param {Limits} limits
 * @returns {Promise<T>}
 */
const waitUntil = async (what, check, limits) => {
  const value = check();
  if (value !== undefined) return value;
  const failure = limits.abort?.();
  if (failure !== undefined)
    throw new Error(`${failure} while waiting for ${what}`);
  if (Date.now() > limits.deadline)
    throw new Error(`timed out waiting for ${what}`);
  await sleep(POLL_MILLISECONDS);
  return waitUntil(what, check, limits);
};

/**
 * The current release once the app reports ready as that commit and the
 * follower has recorded it on the latest launch.
 * @param {Context} context @param {import("./rules.mjs").FollowState} state
 */
const readyRelease = (context, state) => {
  const { current, launches } = state;
  const record = readReady(context);
  const launch = launches.at(-1);
  return current !== undefined &&
    record?.commit === current.commit &&
    record.pid === launch?.pid &&
    launch.readyAt !== undefined
    ? current
    : undefined;
};

/** @param {Context} context */
const requireCurrent = (context) => {
  const { current } = readState(context);
  if (current === undefined) throw new Error("No build is running yet.");
  return current;
};

/** @param {Context} context */
const baseline = async (context) => {
  const current = await waitUntil(
    "the first build to report ready",
    () => readyRelease(context, readState(context)),
    limitsOf(context),
  );
  return `${current.name} ready`;
};

/** @param {Context} context */
const visibleEdit = async (context) => {
  const before = requireCurrent(context);
  const commit = context.scenario.changeScreen(context.paths.repo);
  const current = await waitUntil(
    `${shortName(commit)} to report ready`,
    () => {
      const release = readyRelease(context, readState(context));
      return release?.commit === commit ? release : undefined;
    },
    limitsOf(context),
  );
  const { previous } = readState(context);
  if (previous?.commit !== before.commit) {
    throw new Error(`${before.name} should be the previous build.`);
  }
  return `${current.name} ready, previous ${before.name}`;
};

/** @param {Context} context */
const brokenEdit = async (context) => {
  const good = requireCurrent(context);
  const commit = context.scenario.breakApp(context.paths.repo);
  const line = `rolled back ${shortName(commit)} -> ${good.name}`;
  await waitUntil(
    line,
    () => {
      const state = readState(context);
      const marked = Object.values(state.bad).some(
        (entry) => entry.commit === commit,
      );
      return marked &&
        readyRelease(context, state)?.commit === good.commit &&
        readLog(context).includes(line)
        ? true
        : undefined;
    },
    limitsOf(context),
  );
  return `${shortName(commit)} marked bad, ${good.name} runs again`;
};

/**
 * Asks the app to quit and waits for it, through the same ownership check the
 * follower uses, so a reused pid never receives a signal.
 * @param {Context} context @param {import("./rules.mjs").Launch} launch
 */
const quitApp = async (context, launch) => {
  const app = adoptProcess(
    launch.pid,
    join(context.paths.releases, shortName(launch.commit)),
  );
  if (app === undefined) throw new Error("The app is not the running release.");
  app.signal("SIGTERM");
  await waitUntil(
    `app ${String(launch.pid)} to quit`,
    () => (isRunning(launch.pid) ? undefined : true),
    within(GRACE_MILLISECONDS),
  );
};

/** @param {Context} context */
const stop = async (context) => {
  const { child, result } = context.follower;
  child.kill("SIGTERM");
  const code = await waitUntil(
    "the follower to exit",
    result,
    within(context.stepTimeoutMilliseconds),
  );
  if (code !== 0)
    throw new Error(`The follower exited ${String(code)}, not 0.`);
  const launch = readState(context).launches.at(-1);
  if (launch === undefined || !isRunning(launch.pid)) {
    throw new Error("The app did not keep running after the follower stopped.");
  }
  await quitApp(context, launch);
  return `follower exited 0, app ${String(launch.pid)} kept running until it was asked to quit`;
};

/** @type {ReadonlyArray<Step>} */
const STEPS = [
  { name: "baseline", run: baseline },
  { name: "visible edit", run: visibleEdit },
  { name: "broken edit with rollback", run: brokenEdit },
  { name: "stop", run: stop },
];

/** @param {string} name @param {number} started @param {Readonly<{ detail: string; status: "FAIL" | "PASS" | "SKIP" }>} outcome @returns {StepResult} */
const finish = (name, started, outcome) => ({
  ...outcome,
  name,
  seconds: Math.round((Date.now() - started) / 100) / 10,
});

/** @param {StepResult} step */
const report = ({ detail, name, seconds, status }) => {
  console.info(`${status} ${name} ${String(seconds)}s - ${detail}`);
};

/** @param {Step} step @param {Context} context @returns {Promise<StepResult>} */
const runStep = async (step, context) => {
  const started = Date.now();
  try {
    const detail = await step.run(context);
    return finish(step.name, started, { detail, status: "PASS" });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return finish(step.name, started, { detail, status: "FAIL" });
  }
};

/**
 * Runs the steps in order; after a failure the run skips the rest.
 * @param {Context} context @param {ReadonlyArray<Step>} steps @param {ReadonlyArray<StepResult>} [done]
 * @returns {Promise<ReadonlyArray<StepResult>>}
 */
const runSteps = async (context, steps, done = []) => {
  const [step, ...rest] = steps;
  if (step === undefined) return done;
  const result = await runStep(step, context);
  report(result);
  if (result.status === "FAIL") {
    const skipped = rest.map((later) =>
      finish(later.name, Date.now(), {
        detail: "an earlier step failed",
        status: "SKIP",
      }),
    );
    skipped.forEach(report);
    return [...done, result, ...skipped];
  }
  return runSteps(context, rest, [...done, result]);
};

/** @param {Paths} paths @param {Scenario} scenario @returns {Follower} */
const startFollower = (paths, scenario) => {
  const log = openSync(paths.log, "w");
  const child = spawn(
    process.execPath,
    [
      FOLLOWER,
      "--checkout",
      paths.repo,
      "--ref",
      scenario.branch,
      "--state",
      dirname(paths.state),
      "--restart",
      "now",
      ...scenario.flags,
    ],
    { stdio: ["ignore", log, log] },
  );
  closeSync(log);
  /** @type {number | string | undefined} */
  let ended;
  child.once("error", () => {
    ended ??= "could not start";
  });
  child.once("exit", (code, signal) => {
    ended = code ?? signal ?? "unknown";
  });
  return { child, result: () => ended };
};

/** Stops what a failed run left behind: the follower, then the app it started. @param {Context} context */
const cleanUp = async (context) => {
  const { child, result } = context.follower;
  if (result() === undefined) child.kill("SIGTERM");
  await waitUntil(
    "the follower to exit",
    result,
    within(GRACE_MILLISECONDS),
  ).catch(() => {
    child.kill("SIGKILL");
  });
  const launch = readState(context).launches.at(-1);
  const app =
    launch === undefined
      ? undefined
      : adoptProcess(
          launch.pid,
          join(context.paths.releases, shortName(launch.commit)),
        );
  app?.signal("SIGTERM");
  await waitUntil(
    "the app to quit",
    () => (app === undefined || !isRunning(app.pid) ? true : undefined),
    within(GRACE_MILLISECONDS),
  ).catch(() => {
    app?.signal("SIGKILL");
  });
};

/** @param {AcceptanceOptions} options @param {number} started @param {ReadonlyArray<StepResult>} steps */
const conclude = ({ fake, root }, started, steps) => {
  const passed = steps.every(({ status }) => status === "PASS");
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  const mode = fake ? "fake" : "real";
  writeFileSync(
    join(root, REPORT),
    `${JSON.stringify({ mode, passed, root, seconds, steps }, undefined, 2)}\n`,
  );
  console.info(
    `desktop-follow acceptance (${mode}): ${passed ? "PASS" : "FAIL"} in ${String(seconds)}s, report ${join(root, REPORT)}`,
  );
  return passed ? 0 : 1;
};

/** @param {AcceptanceOptions} options @returns {Promise<number>} the process exit code */
export const runAcceptance = async (options) => {
  const started = Date.now();
  const scenario = options.fake ? FAKE : REAL;
  const paths = pathsOf(options.root);
  mkdirSync(options.root, { recursive: true });
  scenario.prepare(paths.repo);
  /** @type {Context} */
  const context = {
    follower: startFollower(paths, scenario),
    paths,
    scenario,
    stepTimeoutMilliseconds: options.stepTimeoutMilliseconds,
  };
  try {
    return conclude(options, started, await runSteps(context, STEPS));
  } finally {
    await cleanUp(context);
  }
};

/** @param {ReadonlyArray<string>} argv @returns {Promise<number>} the process exit code */
export const main = async (argv) => {
  try {
    return await runAcceptance(parseAcceptanceArguments(argv));
  } catch (error) {
    if (error instanceof AcceptanceUsageError) {
      console.error(`${error.message}\n${USAGE}`);
      return 2;
    }
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
};

if (isDirectRun(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
