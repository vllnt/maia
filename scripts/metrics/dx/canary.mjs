/**
 * The recorded local canary, end to end, in one command (`pnpm
 * metrics:canary`): it builds and packs the commit as a canary, timing each
 * step of `canary-path.mjs`, updates 2 test Nodes that each hold a live
 * Session from the previous build to that canary through the updater's own
 * install step (the packed-install case of the upgrade suite), collects the DX
 * report that names the canary and runs `check --require-measured` on it.
 *
 * The test Nodes are units of a user service manager the run starts for
 * itself, under a scratch home in `/tmp`, so no install reaches the account's
 * home or units. Every unit and the scratch folder carry the run's ID; the
 * run removes them on every way out, and `--clean <run id>` removes what a
 * killed run left.
 */
import { spawn } from "node:child_process";
import console from "node:console";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, loadavg } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { runCommand } from "../../lib/process.mjs";
import {
  assertInstalledVersions,
  pnpmInstall,
  releaseDependencies,
  stageTarballs,
  writeInstallProject,
} from "../../release/installed-lifecycle.mjs";

import { canaryPath, stagedStep } from "./canary-path.mjs";
import { run as dx } from "./dx.mjs";
import { timingSchemaVersion } from "./report.mjs";

const usage = `Usage:
  node scripts/metrics/dx/canary.mjs --runs <file> --window <from>..<to>
  node scripts/metrics/dx/canary.mjs --clean <run id>`;

/** The canary of a local run, and the previous build the test Nodes start on: the same commit packed as an earlier version. */
export const versions = Object.freeze({
  canary: "0.0.0-canary.2",
  previous: "0.0.0-canary.1",
});
/** The upgrade suite, the case of it that installs the packed canary, and the variable that hands the case its plan. */
export const suite = Object.freeze({
  case: "What a packed canary installed by the updater keeps",
  file: "src/testing/restart-session.integration.test.ts",
  plan: "MAIA_NODE_CANARY_INSTALL",
});
const manifests = [
  "packages/protocol",
  "packages/sdk",
  "packages/agent",
  "services/node",
  "packages/client-core",
  "apps/cli",
].map((directory) => `${directory}/package.json`);

/** @typedef {Readonly<{ evidence: string; id: string; runs: string; scratch: string; sha: string; window: string }>} Run */

/** The command that runs now, and the signal that asked the run to end, once one did: no further step starts. */
const state = {
  child: /** @type {import("node:child_process").ChildProcess | undefined} */ (
    undefined
  ),
  interrupted: /** @type {string | undefined} */ (undefined),
};

/** @param {string} id */
const unitOf = (id) => `maia-canary-${id}`;
/** @param {string} id */
const scratchOf = (id) => `/tmp/mc-${id}`;

/**
 * What one short command of the host answers; nothing where the host has no
 * such command.
 * @param {string} command @param {ReadonlyArray<string>} arguments_
 */
const ask = (command, arguments_) => {
  try {
    return runCommand({
      arguments: arguments_,
      command,
      cwd: repositoryRoot,
    }).stdout.trim();
  } catch {
    return "";
  }
};

/**
 * Why the run cannot start here, or nothing when it can. The checkout must be
 * clean before the first step, because the run puts the manifests back as the
 * commit has them.
 * @param {Readonly<{ manager: string; status: string }>} host what the host answered: its service manager's state and `git status --porcelain`
 */
export const refusal = ({ manager, status }) => {
  if (!["degraded", "running"].includes(manager)) {
    return `No user service manager answers here (is-system-running: ${manager || "no answer"}). The recorded canary installs its 2 test Nodes as units of a user service manager it starts for itself, so it needs Linux and a login session whose user service manager answers \`systemctl --user is-system-running\` with running or degraded. It never falls back to the in-process restart.`;
  }
  return status === ""
    ? undefined
    : `The checkout has uncommitted changes, so the build would not be the commit's:\n${status}`;
};

/**
 * The timing file of one run: what `collect --canary-timing` reads.
 * @param {Readonly<{ commit: string; load: Readonly<{ after: number; before: number }>; startedAt: string; steps: ReadonlyArray<Readonly<{ name: string; seconds: number }>> }>} timed
 */
export const timingFile = ({ commit, load, startedAt, steps }) => ({
  commit,
  kind: "local",
  load,
  schema: timingSchemaVersion,
  seconds:
    Math.round(steps.reduce((sum, { seconds }) => sum + seconds, 0) * 1000) /
    1000,
  startedAt,
  steps,
  version: versions.canary,
});

/** The account's unit folder and Maia unit files: what no run may change. */
const accountUnits = () =>
  [
    ask("ls", [
      "-laR",
      "--time-style=full-iso",
      join(homedir(), ".config/systemd/user"),
    ]),
    ask("systemctl", ["--user", "list-unit-files", "maia*", "--no-legend"]),
  ].join("\n");

/**
 * What a run left behind: its units, their files and its scratch folder.
 * @param {string} id
 */
const leftBy = (id) => {
  const pattern = `${unitOf(id)}*`;
  return [
    ask("systemctl", ["--user", "list-units", "--all", pattern, "--no-legend"]),
    ask("systemctl", ["--user", "list-unit-files", pattern, "--no-legend"]),
    existsSync(scratchOf(id)) ? scratchOf(id) : "",
  ].filter((line) => line !== "");
};

/**
 * Stops the run's units and removes its scratch folder; gives what remains.
 * @param {string} id
 */
export const clean = (id) => {
  if (!/^[a-z][\da-z]{1,7}$/u.test(id)) {
    throw new Error(`A run ID is a letter and up to 7 letters or digits.`);
  }
  ask("systemctl", ["--user", "stop", `${unitOf(id)}.service`]);
  ask("systemctl", ["--user", "stop", `${unitOf(id)}-lifecycle.service`]);
  // The service manager leaves folders nobody may write in its runtime folder.
  const sealed = join(scratchOf(id), "r", "systemd", "inaccessible");
  if (existsSync(sealed)) {
    readdirSync(sealed).forEach((name) => {
      chmodSync(join(sealed, name), 0o700);
    });
    chmodSync(sealed, 0o700);
  }
  rmSync(scratchOf(id), { force: true, recursive: true });
  return leftBy(id);
};

/**
 * Runs one command to its end, its output in a log file of the evidence
 * folder as it comes, and gives the seconds it took, to the millisecond. The
 * shared `runCommand` blocks until its command ends, so a signal could not end
 * a step or start the cleanup before then. The command leads a process group
 * of its own, so a signal ends what it started too.
 * @param {Run} run @param {string} name @param {Readonly<{ arguments: ReadonlyArray<string>; command: string; cwd?: string; environment?: Readonly<NodeJS.ProcessEnv> }>} options
 * @returns {Promise<number>}
 */
const logged = (run, name, options) =>
  new Promise((resolve_, reject) => {
    const log = join(run.evidence, `${name}.log`);
    const failure = () => {
      reject(new Error(`${name} failed or met a signal; see ${log}`));
    };
    if (state.interrupted !== undefined) {
      failure();
      return;
    }
    const output = openSync(log, "a");
    const started = performance.now();
    const child = spawn(options.command, options.arguments, {
      cwd: options.cwd ?? repositoryRoot,
      detached: true,
      env: { ...process.env, ...options.environment },
      stdio: ["ignore", output, output],
    });
    state.child = child;
    child.once("error", reject);
    child.once("exit", (code) => {
      closeSync(output);
      state.child = undefined;
      if (code !== 0 || state.interrupted !== undefined) failure();
      else resolve_(Math.round(performance.now() - started) / 1000);
    });
  });

/**
 * Runs steps of the local-canary path for one version, one after the other,
 * and gives each step's seconds.
 * @param {Run} run @param {string} version @param {ReadonlyArray<import("./canary-path.mjs").CanaryStep>} steps
 */
const runPath = (run, version, steps) => {
  const processHost = join(run.scratch, "process-host");
  /** @type {Record<string, string>} */
  const values = {
    ["CI"]: "true",
    ["GITHUB_ACTIONS"]: "true",
    ["MAIA_NODE_PREBUILT_LINUX_PROCESS_HOST"]: join(
      processHost,
      "maia-process-host-linux-x64",
    ),
    ["MAIA_RELEASE_BUILD"]: "1",
    ["MAIA_RELEASE_VERSION"]: version,
    ["MAIA_SOURCE_REVISION"]: run.sha,
  };
  /** @type {Promise<ReadonlyArray<{ name: string; seconds: number }>>} */
  const none = Promise.resolve([]);
  return steps.reduce(async (before, step) => {
    const done = await before;
    const environment = {
      ...Object.fromEntries(
        (step.environment ?? []).map((name) => [name, values[name]]),
      ),
      ["ARTIFACTS"]: join(run.scratch, `npm-${version}`),
      ["PROCESS_HOST"]: processHost,
      ["UNIT"]: `${unitOf(run.id)}-lifecycle`,
      ["VERSION"]: version,
    };
    // prettier-ignore
    const seconds = await logged(run, `${version}-${step.name}`, { arguments: ["-ec", step.script], command: "bash", environment });
    return [...done, { name: step.name, seconds }];
  }, none);
};

/**
 * Stages one packed version as the updater stages a release it fetched, and
 * gives its release manifest. `prepare` rewrote the manifests for the pack;
 * this puts them back as the commit has them first.
 * @param {Run} run @param {string} version
 */
const stage = async (run, version) => {
  ask("git", ["restore", "--", ...manifests]);
  const root = join(run.scratch, `stage-${version}`);
  const directory = join(run.scratch, `npm-${version}`);
  writeInstallProject(root, releaseDependencies({ directory, version }));
  stageTarballs(root, directory);
  await pnpmInstall(root, 0);
  assertInstalledVersions(root, version);
  return join(
    root,
    "node_modules/@maiaos/node/dist/bin/maia-node.release.json",
  );
};

/**
 * Builds and packs both versions and stages them: the previous one untimed,
 * the canary timed step by step.
 * @param {Run} run
 */
const build = async (run) => {
  try {
    await runPath(run, versions.previous, canaryPath.slice(0, 4));
    const previous = await stage(run, versions.previous);
    const before = loadavg()[0] ?? 0;
    const startedAt = new Date().toISOString();
    const path = await runPath(run, versions.canary, canaryPath);
    const started = performance.now();
    const canary = await stage(run, versions.canary);
    const seconds = Math.round(performance.now() - started) / 1000;
    const steps = [...path, { name: stagedStep, seconds }];
    return { before, canary, previous, startedAt, steps };
  } finally {
    ask("git", ["restore", "--", ...manifests]);
  }
};

/**
 * Starts the run's own user service manager under the scratch home, as a unit
 * that carries the run's ID, and runs the packed-install case of the upgrade
 * suite against it. A failed case still leaves its result, which counts the
 * failure; the report then says so.
 * @param {Run} run @param {Readonly<{ canary: string; previous: string }>} staged
 */
const update = async (run, staged) => {
  const home = join(run.scratch, "h");
  const runtime = join(run.scratch, "r");
  mkdirSync(home);
  mkdirSync(runtime, { mode: 0o700 });
  // prettier-ignore
  const manager = ["--user", "--quiet", `--unit=${unitOf(run.id)}`, "--collect", "-p", "Delegate=yes", "-p", "KillMode=mixed", "-p", "TimeoutStopSec=30", "-p", "Type=notify", `--setenv=HOME=${home}`, `--setenv=XDG_RUNTIME_DIR=${runtime}`, `--setenv=PATH=${process.env.PATH ?? ""}`, "--", "/usr/lib/systemd/systemd", "--user"];
  // prettier-ignore
  await logged(run, "service-manager", { arguments: manager, command: "systemd-run" });
  const plan = {
    canary: { manifest: staged.canary, version: versions.canary },
    home,
    previous: { manifest: staged.previous, version: versions.previous },
    run: run.id,
    runtime,
  };
  await logged(run, "suite", {
    arguments: ["run", "--maxWorkers=2", suite.file, "-t", suite.case],
    command: join(repositoryRoot, "services/node/node_modules/.bin/vitest"),
    cwd: join(repositoryRoot, "services/node"),
    environment: {
      // The account's bus is not the run's: the suite reaches the run's own manager through its runtime folder.
      ["DBUS_SESSION_BUS_ADDRESS"]: undefined,
      ["HOME"]: home,
      ["MAIA_NODE_SHIP_RESULT"]: join(run.evidence, "ship-result.json"),
      [suite.plan]: JSON.stringify(plan),
      ["XDG_RUNTIME_DIR"]: runtime,
    },
  }).catch((/** @type {unknown} */ error) => {
    if (state.interrupted !== undefined) throw error;
    console.error(error instanceof Error ? error.message : String(error));
  });
};

/**
 * The run, from the build to the checked report: it collects the report from
 * the run's own timing file and ship result into the folder of canary reports
 * and checks it as one.
 * @param {Run} run @returns {Promise<number>} the exit code of `check --require-measured`
 */
const record = async (run) => {
  const { before, startedAt, steps, ...staged } = await build(run);
  await update(run, staged);
  const load = { after: loadavg()[0] ?? 0, before };
  const timing = join(run.evidence, "canary-timing.json");
  writeFileSync(
    timing,
    `${JSON.stringify(timingFile({ commit: run.sha, load, startedAt, steps }), undefined, 2)}\n`,
  );
  const ship = join(run.evidence, "ship-result.json");
  const name = `${startedAt.slice(0, 10)}-${run.sha.slice(0, 12)}`;
  // prettier-ignore
  const collected = dx(["collect", "--runs", run.runs, "--window", run.window, "--sha", run.sha, "--label", `local canary ${name}`, "--canary-timing", timing, ...(existsSync(ship) ? ["--ship-result", ship] : [])]);
  if (collected.exitCode !== 0) throw new Error(collected.output);
  const folder = join(repositoryRoot, "scripts/metrics/dx/reports/canary");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${name}.json`), `${collected.output}\n`);
  const checked = dx([
    "check",
    join(folder, `${name}.json`),
    "--require-measured",
  ]);
  (checked.exitCode === 0 ? console.info : console.error)(checked.output);
  return checked.exitCode;
};

/**
 * Checks that the run can start, before the first build step, and names it.
 * @param {string | undefined} runs @param {string | undefined} window
 * @returns {Run}
 */
const prepare = (runs, window) => {
  if (runs === undefined || window === undefined) throw new Error(usage);
  const refused = refusal({
    manager: ask("systemctl", ["--user", "is-system-running"]),
    status: ask("git", ["status", "--porcelain"]),
  });
  if (refused !== undefined) throw new Error(refused);
  const sha = ask("git", ["rev-parse", "HEAD"]);
  // prettier-ignore
  const dry = dx(["collect", "--runs", runs, "--window", window, "--sha", sha, "--label", "dry"]);
  if (dry.exitCode !== 0) throw new Error(dry.output);
  const id = `c${Math.random().toString(36).slice(2, 7)}`;
  if (leftBy(id).length > 0) throw new Error(`Run ${id} exists already.`);
  const evidence = `/tmp/maia-canary-${id}`;
  return { evidence, id, runs, scratch: scratchOf(id), sha, window };
};

/**
 * One run, then its cleanup and the comparison of the account's units with
 * their listing from before.
 * @param {Run} run @returns {Promise<ReadonlyArray<string>>} what is wrong, if anything
 */
const settled = async (run) => {
  const before = accountUnits();
  mkdirSync(run.evidence);
  mkdirSync(run.scratch);
  /** @type {Array<string>} */
  const wrong = [];
  try {
    if ((await record(run)) !== 0) wrong.push("the report is no canary report");
  } catch (error) {
    wrong.push(error instanceof Error ? error.message : String(error));
  } finally {
    wrong.push(...clean(run.id).map((line) => `the run left ${line}`));
  }
  const after = accountUnits();
  const listing = join(run.evidence, "account-units.txt");
  writeFileSync(listing, `# before\n${before}\n# after\n${after}\n`);
  return after === before
    ? wrong
    : [...wrong, `the account's units changed during the run; see ${listing}`];
};

/** @param {ReadonlyArray<string>} argv @returns {Promise<number>} the exit code */
const main = async (argv) => {
  const { values } = parseArgs({
    args: [...argv],
    // prettier-ignore
    options: { clean: { type: "string" }, runs: { type: "string" }, window: { type: "string" } },
  });
  if (values.clean !== undefined) {
    const left = clean(values.clean);
    console.info(left.length === 0 ? "Nothing remains." : left.join("\n"));
    return left.length === 0 ? 0 : 1;
  }
  process.umask(0o022);
  const run = prepare(values.runs, values.window);
  console.info(
    `Run ${run.id}: evidence in ${run.evidence}; a killed run is cleaned with --clean ${run.id}`,
  );
  const wrong = await settled(run);
  if (wrong.length > 0) console.error(wrong.join("\n"));
  return wrong.length === 0 ? 0 : 1;
};

if (isDirectRun(import.meta.url)) {
  /** @param {NodeJS.Signals} signal */
  const interrupt = (signal) => {
    state.interrupted = signal;
    const group = state.child?.pid;
    try {
      if (group !== undefined) process.kill(-group, "SIGTERM");
    } catch {
      // The group ended between the signal and this line.
    }
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
