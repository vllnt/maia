import { spawn } from "node:child_process";
import {
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

import { runCommand, runRepositoryGit } from "../../lib/process.mjs";

import {
  dependencyPaths,
  describeExit,
  emptyState,
  parseReadyRecord,
  parseState,
  sourceTreeIdentity,
} from "./rules.mjs";

/**
 * @typedef {import("./rules.mjs").AppExit} AppExit
 * @typedef {import("./rules.mjs").AppHandle} AppHandle
 * @typedef {import("./rules.mjs").BuildJob} BuildJob
 * @typedef {import("./rules.mjs").BuildResult} BuildResult
 * @typedef {import("./rules.mjs").FollowerIo} FollowerIo
 * @typedef {import("./rules.mjs").FollowOptions} FollowOptions
 * @typedef {import("./rules.mjs").FollowState} FollowState
 * @typedef {import("./rules.mjs").ReadyRecord} ReadyRecord
 * @typedef {import("./rules.mjs").Release} Release
 * @typedef {Readonly<{ appLog: string; build: string; buildLog: string; ready: string; releases: string; statePath: string }>} Layout
 */

const GIT_TIMEOUT_MILLISECONDS = 120_000;
const GIT_OUTPUT_LIMIT_BYTES = 64 * 1024 * 1024;
const BUILD_KILL_GRACE_MILLISECONDS = 5000;
const GROUP_POLL_MILLISECONDS = 100;
const RELEASE_NAME = /^[\da-f]{12,}$/u;

export class FollowLockedError extends Error {}

/** @param {string} state @returns {Layout} */
const layoutOf = (state) => ({
  appLog: join(state, "app.log"),
  build: join(state, "build"),
  buildLog: join(state, "build.log"),
  ready: join(state, "ready.json"),
  releases: join(state, "releases"),
  statePath: join(state, "state.json"),
});

/** @param {string} cwd @param {ReadonlyArray<string>} gitArguments */
const git = (cwd, gitArguments) => {
  const result = runRepositoryGit({
    arguments: gitArguments,
    cwd,
    maximumBufferBytes: GIT_OUTPUT_LIMIT_BYTES,
    timeoutMilliseconds: GIT_TIMEOUT_MILLISECONDS,
  });
  if (result.status !== 0) {
    const detail = result.stderr.trim() || (result.signal ?? "no output");
    throw new Error(`git ${gitArguments[0] ?? ""} failed in ${cwd}: ${detail}`);
  }
  return result.stdout;
};

/** @param {string} checkout @param {string} commit @param {string} directory @returns {unknown} */
const readManifestAt = (checkout, commit, directory) => {
  const result = runRepositoryGit({
    arguments: ["cat-file", "-p", `${commit}:${directory}/package.json`],
    cwd: checkout,
    timeoutMilliseconds: GIT_TIMEOUT_MILLISECONDS,
  });
  try {
    return result.status === 0
      ? /** @type {unknown} */ (JSON.parse(result.stdout))
      : undefined;
  } catch {
    return;
  }
};

/** @param {string} checkout @param {string} ref */
const resolveCommit = (checkout, ref) =>
  git(checkout, ["rev-parse", "--verify", `${ref}^{commit}`]).trim();

/** @param {string} checkout @param {string} commit */
const sourceTreeOf = (checkout, commit) =>
  sourceTreeIdentity(
    git(checkout, [
      "ls-tree",
      "-r",
      commit,
      "--",
      ...dependencyPaths((directory) =>
        readManifestAt(checkout, commit, directory),
      ),
    ]),
  );

/** @param {string} directory */
const commonGitDirectory = (directory) =>
  realpathSync(
    resolve(
      directory,
      git(directory, ["rev-parse", "--git-common-dir"]).trim(),
    ),
  );

/**
 * The build directory must be a linked worktree of the followed checkout,
 * because the build forces a checkout and cleans untracked files in it.
 * @param {string} checkout @param {string} build
 */
export const assertLinkedWorktree = (checkout, build) => {
  const marker = join(build, ".git");
  const linked = existsSync(marker) && lstatSync(marker).isFile();
  if (
    resolve(build) === resolve(checkout) ||
    !linked ||
    commonGitDirectory(build) !== commonGitDirectory(checkout)
  ) {
    throw new Error(
      `${build} is not a linked worktree of ${checkout}; remove it or choose another --state.`,
    );
  }
};

/** @param {string} checkout @param {string} build @param {string} commit */
export const prepareBuildWorktree = (checkout, build, commit) => {
  if (existsSync(build)) {
    assertLinkedWorktree(checkout, build);
    git(build, ["checkout", "--force", "--detach", commit]);
    git(build, ["clean", "-fd"]);
    return;
  }
  mkdirSync(dirname(build), { recursive: true });
  git(checkout, ["worktree", "prune"]);
  git(checkout, ["worktree", "add", "--detach", build, commit]);
};

/** @param {number} pid @param {NodeJS.Signals} name */
const signalGroup = (pid, name) => {
  try {
    process.kill(-pid, name);
  } catch {
    try {
      process.kill(pid, name);
    } catch {
      // The process has exited.
    }
  }
};

/** Whether a process lives, or with a negative pid, any process of that group. @param {number} pid */
const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && Reflect.get(error, "code") === "EPERM";
  }
};

/** @param {number} pid @param {number} grace @returns {Promise<boolean>} whether the group has exited */
const groupGone = async (pid, grace) => {
  if (!isAlive(-pid)) return true;
  if (grace <= 0) return false;
  await sleep(GROUP_POLL_MILLISECONDS);
  return groupGone(pid, grace - GROUP_POLL_MILLISECONDS);
};

/**
 * SIGTERM to a process group, then SIGKILL after the grace period. Settles
 * once every process of the group has exited, so a later build never shares its
 * worktree with a leftover compiler.
 * @param {number} pid @param {number} [grace]
 */
export const stopProcessGroup = async (
  pid,
  grace = BUILD_KILL_GRACE_MILLISECONDS,
) => {
  signalGroup(pid, "SIGTERM");
  if (await groupGone(pid, grace)) return;
  signalGroup(pid, "SIGKILL");
  if (!(await groupGone(pid, grace))) {
    throw new Error(`Process group ${String(pid)} did not exit after SIGKILL.`);
  }
};

/** @param {number} pid */
const commandLine = (pid) => {
  try {
    return runCommand({
      arguments: ["-ww", "-o", "command=", "-p", String(pid)],
      command: "ps",
      cwd: "/",
      timeoutMilliseconds: 5000,
    }).stdout.trim();
  } catch {
    return "";
  }
};

/** @param {import("node:child_process").ChildProcess} child @returns {() => AppExit | undefined} */
const trackExit = (child) => {
  /** @type {AppExit | undefined} */
  let ended;
  child.once("error", () => {
    ended ??= { code: undefined, signal: undefined };
  });
  child.once("exit", (code, signal) => {
    ended = { code: code ?? undefined, signal: signal ?? undefined };
  });
  return () => ended;
};

/**
 * Starts a process in its own group and logs its output to a file, so a
 * deadline can stop it together with everything it started.
 * @param {Readonly<{ arguments?: ReadonlyArray<string>; cwd: string; environment: Readonly<Record<string, string>>; file: string; logMode: "a" | "w"; logPath: string }>} options
 * @returns {AppHandle}
 */
const spawnDetached = ({
  arguments: arguments_ = [],
  cwd,
  environment,
  file,
  logMode,
  logPath,
}) => {
  const log = openSync(logPath, logMode);
  const child = spawn(file, [...arguments_], {
    cwd,
    detached: true,
    env: { ...process.env, ...environment },
    stdio: ["ignore", log, log],
  });
  closeSync(log);
  const exit = trackExit(child);
  const { pid } = child;
  if (pid === undefined) throw new Error(`Cannot start ${file}.`);
  child.unref();
  return {
    exit,
    pid,
    signal: (name) => {
      if (exit() === undefined) signalGroup(pid, name);
    },
  };
};

/**
 * A process an earlier follower started. Usable while its command line
 * still names the release, so a reused pid never receives a signal.
 * @param {number} pid @param {string} releaseDirectory
 * @returns {AppHandle | undefined}
 */
export const adoptProcess = (pid, releaseDirectory) => {
  const owned = () =>
    isAlive(pid) && commandLine(pid).includes(releaseDirectory);
  return owned()
    ? {
        exit: () =>
          isAlive(pid)
            ? undefined
            : { code: undefined, signal: undefined, unknown: true },
        pid,
        signal: (name) => {
          if (owned()) signalGroup(pid, name);
        },
      }
    : undefined;
};

/** @param {string} path @returns {boolean} */
const takeLockFile = (path) => {
  try {
    writeFileSync(path, `${String(process.pid)}\n`, { flag: "wx" });
    return true;
  } catch (error) {
    if (error instanceof Error && Reflect.get(error, "code") === "EEXIST") {
      return false;
    }
    throw error;
  }
};

/**
 * Takes the state directory's lock, replacing one a dead process left.
 * @param {string} stateDirectory
 * @returns {() => void} releases the lock
 */
export const acquireLock = (stateDirectory) => {
  const path = join(stateDirectory, "lock");
  mkdirSync(stateDirectory, { recursive: true });
  if (!takeLockFile(path)) {
    const holder = Number.parseInt(readFileSync(path, "utf8"), 10);
    if (Number.isInteger(holder) && isAlive(holder)) {
      throw new FollowLockedError(
        `Another follower (pid ${String(holder)}) holds ${path}; remove the file if that pid is not a follower.`,
      );
    }
    rmSync(path, { force: true });
    if (!takeLockFile(path)) {
      throw new FollowLockedError(`Cannot take ${path}.`);
    }
  }
  return () => {
    rmSync(path, { force: true });
  };
};

/** @param {string} path @returns {FollowState} */
export const loadState = (path) =>
  existsSync(path) ? parseState(readFileSync(path, "utf8")) : emptyState();

/** @param {string} path @param {FollowState} state */
export const saveState = (path, state) => {
  const temporary = `${path}.tmp-${String(process.pid)}`;
  writeFileSync(temporary, `${JSON.stringify(state, undefined, 2)}\n`);
  renameSync(temporary, path);
};

/** @param {string} path @returns {ReadyRecord | undefined} */
const readReadyFile = (path) => {
  try {
    return parseReadyRecord(readFileSync(path, "utf8"));
  } catch {
    return;
  }
};

/**
 * The runnable file of a copied artifact: the file itself, or the single
 * executable inside a macOS app bundle.
 * @param {string} artifact
 */
export const executableFor = (artifact) => {
  if (statSync(artifact).isFile()) return artifact;
  const directory = join(artifact, "Contents/MacOS");
  const entries = existsSync(directory) ? readdirSync(directory) : [];
  const [first] = entries;
  if (entries.length !== 1 || first === undefined) {
    throw new Error(`${artifact} has no single executable in Contents/MacOS.`);
  }
  return join(directory, first);
};

/**
 * Whether the app is a build of this commit. build.rs bakes the full commit
 * into the executable, and a shared CARGO_TARGET_DIR lets another worktree's
 * build replace the app this build wrote. A missing or unreadable app counts
 * as not built from it.
 * @param {string} artifact @param {string} commit
 */
const builtFrom = (artifact, commit) => {
  try {
    return readFileSync(executableFor(artifact)).includes(commit);
  } catch {
    return false;
  }
};

/**
 * Copies the app into the release, checking the copy so a write by another
 * build during the copy cannot slip through. False leaves no release.
 * @param {string} source @param {string} releases @param {Release} release
 */
const publishRelease = (source, releases, { commit, name }) => {
  const staging = join(releases, `.${name}.staging`);
  rmSync(staging, { force: true, recursive: true });
  mkdirSync(staging, { recursive: true });
  const copy = join(staging, basename(source));
  cpSync(source, copy, { recursive: true, verbatimSymlinks: true });
  if (!builtFrom(copy, commit)) {
    rmSync(staging, { force: true, recursive: true });
    return false;
  }
  rmSync(join(releases, name), { force: true, recursive: true });
  renameSync(staging, join(releases, name));
  return true;
};

/**
 * A shell reports a command a signal killed as 128 plus the signal number.
 * @param {AppExit} exit
 */
const endedBySignal = ({ code, signal }) =>
  signal !== undefined || (code ?? 0) > 128;

/**
 * What a finished build command left behind: a release copy, or the reason
 * there is none. A build a signal ended says nothing about its source, so it
 * is transient, and so is an app another worktree's build wrote. A build that
 * exits with an error is the source's fault.
 * @param {Readonly<{ layout: Layout; options: FollowOptions; release: Release }>} build
 * @param {AppExit} exit
 * @returns {BuildResult}
 */
const finishBuild = ({ layout, options, release }, exit) => {
  const artifact = resolve(layout.build, options.app);
  if (exit.code !== 0) {
    return {
      ok: false,
      reason: `the build command exited with ${describeExit(exit)} (see ${layout.buildLog})`,
      transient: endedBySignal(exit),
    };
  }
  if (!existsSync(artifact)) {
    return { ok: false, reason: `the build produced no ${options.app}` };
  }
  try {
    if (publishRelease(artifact, layout.releases, release)) return { ok: true };
    return {
      ok: false,
      reason: `${options.app} is not a build of ${release.name}; another worktree's build may have replaced it in the shared target directory`,
      transient: true,
    };
  } catch (error) {
    return { ok: false, reason: `copying the build failed: ${String(error)}` };
  }
};

/** @param {FollowOptions} options @param {Layout} layout @param {Release} release @returns {AppHandle} */
const spawnBuild = (options, layout, release) => {
  prepareBuildWorktree(options.checkout, layout.build, release.commit);
  rmSync(resolve(layout.build, options.app), { force: true, recursive: true });
  return spawnDetached({
    arguments: ["-c", options.buildCommand],
    cwd: layout.build,
    environment: {
      ["MAIA_DESKTOP_BUILD_COMMIT"]: release.commit,
      ["MAIA_DESKTOP_BUILD_TREE"]: release.tree,
    },
    file: "/bin/sh",
    logMode: "w",
    logPath: layout.buildLog,
  });
};

/** @param {FollowOptions} options @param {Layout} layout @param {Release} release @returns {BuildJob} */
const startBuild = (options, layout, release) => {
  const build = spawnBuild(options, layout, release);
  /** @type {BuildResult | undefined} */
  let outcome;
  return {
    cancel: () => stopProcessGroup(build.pid),
    result: () => {
      const exit = build.exit();
      if (exit !== undefined) {
        outcome ??= finishBuild({ layout, options, release }, exit);
      }
      return outcome;
    },
  };
};

/** @param {FollowOptions} options @param {Layout} layout @param {Release} release @returns {AppHandle} */
const launchApp = (options, layout, release) => {
  const artifact = join(layout.releases, release.name, basename(options.app));
  return spawnDetached({
    cwd: dirname(artifact),
    environment: { ["MAIA_DESKTOP_READY_FILE"]: layout.ready },
    file: executableFor(artifact),
    logMode: "a",
    logPath: layout.appLog,
  });
};

/** @param {string} releases @param {string} name */
const removeRelease = (releases, name) => {
  if (RELEASE_NAME.test(name)) {
    rmSync(join(releases, name), { force: true, recursive: true });
  }
};

/**
 * The follower's real side effects: git, build and app processes, and the
 * state directory.
 * @param {FollowOptions} options
 * @param {(line: string) => void} log
 * @param {() => boolean} stopRequested
 * @returns {FollowerIo}
 */
export const createFollowerIo = (options, log, stopRequested) => {
  const layout = layoutOf(options.state);
  const { checkout } = options;
  mkdirSync(layout.releases, { recursive: true });
  return {
    adopt: (pid, release) =>
      adoptProcess(pid, join(layout.releases, release.name)),
    clearReady: () => {
      rmSync(layout.ready, { force: true });
    },
    launch: (release) => launchApp(options, layout, release),
    loadState: () => loadState(layout.statePath),
    log,
    now: () => Date.now(),
    readReady: () => readReadyFile(layout.ready),
    removeRelease: (name) => {
      removeRelease(layout.releases, name);
    },
    resolveCommit: (ref) => resolveCommit(checkout, ref),
    saveState: (state) => {
      saveState(layout.statePath, state);
    },
    sleep: (milliseconds) => sleep(milliseconds),
    sourceTree: (commit) => sourceTreeOf(checkout, commit),
    startBuild: (release) => startBuild(options, layout, release),
    stopRequested,
  };
};
