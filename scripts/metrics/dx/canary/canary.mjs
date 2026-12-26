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
 * killed run left. Both also remove the folder the suite's updater leaves in
 * `/tmp` when a signal ends it, which the updater's state file ties to the run.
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
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, loadavg } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../../../dev/environment.mjs";
import { runCommand } from "../../../lib/process.mjs";
import {
  assertInstalledVersions,
  pnpmInstall,
  releaseDependencies,
  stageTarballs,
  writeInstallProject,
} from "../../../release/verify/installed-lifecycle.mjs";
import { run as dx } from "../dx.mjs";
import { canaryReportName, timingSchemaVersion } from "../report/report.mjs";

import { canaryPath, runValues, stagedStep } from "./canary-path.mjs";

const usage = `Usage:
  node scripts/metrics/dx/canary/canary.mjs --runs <file> --window <from>..<to>
  node scripts/metrics/dx/canary/canary.mjs --clean <run id>`;

/** The canary of a local run, and the previous build the test Nodes start on: the same commit packed as an earlier version. */
export const versions = Object.freeze({
  canary: "0.0.0-canary.2",
  previous: "0.0.0-canary.1",
});
/** The upgrade suite, the case of it that installs the packed canary, and the variable that hands the case its plan. */
export const suite = Object.freeze({
  case: "What a packed canary installed by the updater keeps",
  file: "src/testing/restarts/restart-session.integration.test.ts",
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
 * The folders in `root` that the updater of a run's upgrade suite left. The
 * suite makes one there under a random name and removes it when its case ends,
 * so a suite that met a signal leaves it. The folder is the run's when the
 * updater's state file in it names a test Node's home, which sits in the
 * run's scratch folder. One without a state file is no run's to remove.
 * @param {string} id @param {string} root
 */
const updaterFolders = (id, root) =>
  readdirSync(root)
    .filter((name) => name.startsWith("maia-ship-updater-"))
    .map((name) => join(root, name))
    .filter((folder) => {
      try {
        const state = readFileSync(join(folder, "state.json"), "utf8");
        return state.includes(`${scratchOf(id)}/`);
      } catch {
        return false;
      }
    });

/**
 * Removes the folders the updater of a run's upgrade suite left in `root`;
 * gives those that remain.
 * @param {string} id @param {string} [root]
 */
export const removeUpdaterFolders = (id, root = "/tmp") => {
  updaterFolders(id, root).forEach((folder) => {
    rmSync(folder, { force: true, recursive: true });
  });
  return updaterFolders(id, root);
};

/**
 * What a run left behind: its units, their files, its scratch folder and its
 * updater's folders.
 * @param {string} id
 */
const leftBy = (id) => {
  const pattern = `${unitOf(id)}*`;
  return [
    ask("systemctl", ["--user", "list-units", "--all", pattern, "--no-legend"]),
    ask("systemctl", ["--user", "list-unit-files", pattern, "--no-legend"]),
    existsSync(scratchOf(id)) ? scratchOf(id) : "",
    ...updaterFolders(id, "/tmp"),
  ].filter((line) => line !== "");
};

/**
 * Stops the run's units and removes its updater's folders and its scratch
 * folder; gives what remains.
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
  removeUpdaterFolders(id);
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
 * The variables one step of the path runs with: the step's own, each value
 * that the workflow takes from its run replaced by this run's, then the four
 * every step gets.
 * @param {Run} run @param {string} version @param {import("./canary-path.mjs").CanaryStep} step
 * @returns {Record<string, string>}
 */
export const stepEnvironment = (run, version, step) => {
  const processHost = join(run.scratch, "process-host");
  const own = new Map([
    [runValues.processHost, join(processHost, "maia-process-host-linux-x64")],
    [runValues.revision, run.sha],
    [runValues.version, version],
  ]);
  return {
    ...Object.fromEntries(
      Object.entries(step.environment ?? {}).map(([name, value]) => [
        name,
        own.get(value) ?? value,
      ]),
    ),
    ["ARTIFACTS"]: join(run.scratch, `npm-${version}`),
    ["PROCESS_HOST"]: processHost,
    ["UNIT"]: `${unitOf(run.id)}-lifecycle`,
    ["VERSION"]: version,
  };
};

/**
 * Runs steps of the local-canary path for one version, one after the other,
 * and gives each step's seconds.
 * @param {Run} run @param {string} version @param {ReadonlyArray<import("./canary-path.mjs").CanaryStep>} steps
 */
const runPath = (run, version, steps) => {
  /** @type {Promise<ReadonlyArray<{ name: string; seconds: number }>>} */
  const none = Promise.resolve([]);
  return steps.reduce(async (before, step) => {
    const done = await before;
    const environment = stepEnvironment(run, version, step);
    // prettier-ignore
    const seconds = await logged(run, `${version}-${step.name}`, { arguments: ["-ec", step.script], command: "bash", environment });
    return [...done, { name: step.name, seconds }];
  }, none);
};

/**
 * The package manager's configuration, store, cache and state for the staged
 * installs: in the run's scratch folder, as the updater gives its own install
 * a home, so the account's package store gets no entry of the packed canary.
 * The configuration folder moves too: a store named in the account's own
 * configuration would win over the scratch store.
 * @param {string} scratch
 */
export const packageFolders = (scratch) => ({
  ["XDG_CACHE_HOME"]: join(scratch, "pnpm", "cache"),
  ["XDG_CONFIG_HOME"]: join(scratch, "pnpm", "config"),
  ["XDG_DATA_HOME"]: join(scratch, "pnpm", "data"),
  ["XDG_STATE_HOME"]: join(scratch, "pnpm", "state"),
});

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
  // prettier-ignore
  await pnpmInstall(root, 0, { ...process.env, ...packageFolders(run.scratch) });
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
 * That the suite failed, with its log, as the one thing wrong; a signal ends
 * the run instead.
 * @param {unknown} error
 */
const suiteFailure = (error) => {
  if (state.interrupted !== undefined) throw error;
  return [
    `the upgrade ${error instanceof Error ? error.message : String(error)}`,
  ];
};

/**
 * How the run starts the packed-install case of the upgrade suite, under the
 * scratch home and runtime folder it names. The plan in the variable
 * `suite.plan` is the switch of that case: without it the suite skips the
 * case and installs nothing.
 * @param {Run} run @param {Readonly<{ canary: string; previous: string }>} staged
 */
export const suiteRun = (run, staged) => {
  const home = join(run.scratch, "h");
  const runtime = join(run.scratch, "r");
  const plan = {
    canary: { manifest: staged.canary, version: versions.canary },
    home,
    previous: { manifest: staged.previous, version: versions.previous },
    run: run.id,
    runtime,
  };
  return {
    arguments: ["run", "--maxWorkers=2", suite.file, "-t", suite.case],
    command: join(repositoryRoot, "services/node/node_modules/.bin/vitest"),
    cwd: join(repositoryRoot, "services/node"),
    environment: {
      // The account's bus is not the run's: the suite reaches the run's own manager through its runtime folder.
      ["DBUS_SESSION_BUS_ADDRESS"]: undefined,
      ["HOME"]: home,
      ["MAIA_NODE_SHIP_RESULT"]: join(run.evidence, "ship-result.json"),
      [suite.plan]: JSON.stringify(plan),
      ["XDG_CONFIG_HOME"]: join(home, ".config"),
      ["XDG_RUNTIME_DIR"]: runtime,
    },
    home,
    runtime,
  };
};

/**
 * How `systemd-run` starts the run's own user service manager: a unit that
 * carries the run's ID, under the scratch home and runtime folder. A manager
 * finds user units in `$XDG_CONFIG_HOME/systemd/user`, and a unit started by
 * the account's manager inherits that manager's variables; the hosted Ubuntu
 * image sets `XDG_CONFIG_HOME` to the account's own folder. The manager is
 * given the scratch home's, the folder the installer writes its units to.
 * @param {Run} run @param {string} home @param {string} runtime
 */
export const managerArguments = (run, home, runtime) =>
  // prettier-ignore
  ["--user", "--quiet", `--unit=${unitOf(run.id)}`, "--collect", "-p", "Delegate=yes", "-p", "KillMode=mixed", "-p", "TimeoutStopSec=30", "-p", "Type=notify", `--setenv=HOME=${home}`, `--setenv=XDG_CONFIG_HOME=${join(home, ".config")}`, `--setenv=XDG_RUNTIME_DIR=${runtime}`, `--setenv=PATH=${process.env.PATH ?? ""}`, "--", "/usr/lib/systemd/systemd", "--user"];

/**
 * Starts the run's own user service manager under the scratch home, as a unit
 * that carries the run's ID, and runs the packed-install case of the upgrade
 * suite against it. A failed case still leaves its result, which counts the
 * failure; the report then says so, and so does this step.
 * @param {Run} run @param {Readonly<{ canary: string; previous: string }>} staged
 * @returns {Promise<ReadonlyArray<string>>} that the suite failed, and its log; nothing when it passed
 */
const update = async (run, staged) => {
  const { home, runtime, ...packedCase } = suiteRun(run, staged);
  mkdirSync(home);
  mkdirSync(runtime, { mode: 0o700 });
  // prettier-ignore
  await logged(run, "service-manager", { arguments: managerArguments(run, home, runtime), command: "systemd-run" });
  return logged(run, "suite", packedCase).then(() => [], suiteFailure);
};

/**
 * Writes a run's report. `wx` refuses a file that exists: no run writes over
 * another run's report, and the refusal keeps what the run already found
 * wrong.
 * @param {string} report @param {string} text @param {ReadonlyArray<string>} wrong
 */
const writeNew = (report, text, wrong) => {
  try {
    writeFileSync(report, text, { flag: "wx" });
  } catch (error) {
    const refused = error instanceof Error ? error.message : String(error);
    throw new Error([...wrong, refused].join("\n"), { cause: error });
  }
};

/**
 * The run, from the build to the checked report: it collects the report from
 * the run's own timing file and ship result into the folder of canary
 * reports, under a name no other run has, and checks it as one. A canary that
 * dropped a Session, failed an update or failed its suite still leaves its
 * report, with the true numbers.
 * @param {Run} run @param {Host} on
 * @returns {Promise<ReadonlyArray<string>>} what is wrong with the canary: that the suite failed, and what `check --require-measured` says
 */
const record = async (run, on) => {
  const { before, startedAt, steps, ...staged } = await on.build(run);
  const failed = await on.update(run, staged);
  const load = { after: loadavg()[0] ?? 0, before };
  const timing = join(run.evidence, "canary-timing.json");
  // prettier-ignore
  writeFileSync(timing, `${JSON.stringify(timingFile({ commit: run.sha, load, startedAt, steps }), undefined, 2)}\n`);
  const ship = join(run.evidence, "ship-result.json");
  const name = canaryReportName(startedAt, run.sha);
  const label = `local canary ${name.slice(0, -5)}${failed.length === 0 ? "" : "; the upgrade suite failed"}`;
  // prettier-ignore
  const collected = dx(["collect", "--runs", run.runs, "--window", run.window, "--sha", run.sha, "--label", label, "--canary-timing", timing, ...(existsSync(ship) ? ["--ship-result", ship] : [])]);
  if (collected.exitCode !== 0) {
    throw new Error([...failed, collected.output].join("\n"));
  }
  mkdirSync(on.folder, { recursive: true });
  const report = join(on.folder, name);
  writeNew(report, `${collected.output}\n`, failed);
  const checked = dx(["check", report, "--require-measured"]);
  if (checked.exitCode === 0) on.log.info(checked.output);
  return [...failed, ...(checked.exitCode === 0 ? [] : [checked.output])];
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
 * @param {Run} run @param {Host} on @returns {Promise<ReadonlyArray<string>>} what is wrong, if anything
 */
const settled = async (run, on) => {
  const before = on.accountUnits();
  mkdirSync(run.evidence);
  mkdirSync(run.scratch);
  /** @type {Array<string>} */
  const wrong = [];
  try {
    wrong.push(...(await record(run, on)));
  } catch (error) {
    wrong.push(error instanceof Error ? error.message : String(error));
  } finally {
    wrong.push(...on.clean(run.id).map((line) => `the run left ${line}`));
  }
  const after = on.accountUnits();
  const listing = join(run.evidence, "account-units.txt");
  writeFileSync(listing, `# before\n${before}\n# after\n${after}\n`);
  return after === before
    ? wrong
    : [...wrong, `the account's units changed during the run; see ${listing}`];
};

/**
 * What a run does on its host, and where its report goes; a test hands `main`
 * stand-ins for the build and the update.
 * @typedef {Readonly<{ accountUnits: () => string; build: (run: Run) => Promise<Readonly<{ before: number; canary: string; previous: string; startedAt: string; steps: ReadonlyArray<Readonly<{ name: string; seconds: number }>> }>>; clean: (id: string) => ReadonlyArray<string>; folder: string; log: Pick<Console, "error" | "info">; prepare: (runs: string | undefined, window: string | undefined) => Run; update: (run: Run, staged: Readonly<{ canary: string; previous: string }>) => Promise<ReadonlyArray<string>> }>} Host
 * @type {Host}
 */
const host = Object.freeze({
  accountUnits,
  build,
  clean,
  folder: join(repositoryRoot, "scripts/metrics/dx/reports/canary"),
  log: console,
  prepare,
  update,
});

/**
 * The command. It exits 1 when anything is wrong with the run: a dropped
 * Session, a failed or rolled-back update, an unmeasured ship metric, a suite
 * that failed, or something the run left behind.
 * @param {ReadonlyArray<string>} argv @param {Host} [on] @returns {Promise<number>} the exit code
 */
export const main = async (argv, on = host) => {
  const { values } = parseArgs({
    args: [...argv],
    // prettier-ignore
    options: { clean: { type: "string" }, runs: { type: "string" }, window: { type: "string" } },
  });
  if (values.clean !== undefined) {
    const left = on.clean(values.clean);
    on.log.info(left.length === 0 ? "Nothing remains." : left.join("\n"));
    return left.length === 0 ? 0 : 1;
  }
  process.umask(0o022);
  const run = on.prepare(values.runs, values.window);
  on.log.info(
    `Run ${run.id}: evidence in ${run.evidence}; a killed run is cleaned with --clean ${run.id}`,
  );
  const wrong = await settled(run, on);
  if (wrong.length > 0) on.log.error(wrong.join("\n"));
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
