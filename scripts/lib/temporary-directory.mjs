import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, posix } from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";

/**
 * Temporary directories that go away with the process. Where /tmp is memory,
 * a directory a run leaves behind holds RAM until the host reboots. Its own
 * `remove`, the process exit, SIGINT and SIGTERM each remove a directory
 * made here. A process started to run in them (`ownProcess`) stops first,
 * so it never runs on a removed directory or outlives the run. A SIGKILL
 * skips every handler; a caller that must survive it sweeps on its next
 * start.
 */

/** @type {Set<string>} */
const owned = new Set();
const SIGNALS = /** @type {const} */ (["SIGINT", "SIGTERM"]);
/** How long a process gets to exit on SIGTERM before SIGKILL. */
const STOP_TIMEOUT_MS = 10_000;

/** @typedef {{ readonly exitCode: number | null; readonly signalCode: NodeJS.Signals | null; kill: (signal: NodeJS.Signals) => boolean; once: (event: "exit", listener: () => void) => unknown }} OwnedProcess */

/** @type {Set<OwnedProcess>} */
const processes = new Set();

/** @param {OwnedProcess} child */
const isRunning = (child) =>
  child.exitCode === null && child.signalCode === null;

/**
 * Sends SIGTERM and resolves once the process exits, after SIGKILL if it
 * takes longer than the timeout.
 * @param {OwnedProcess} child
 * @returns {Promise<void>}
 */
const stopProcess = (child) =>
  new Promise((resolve) => {
    if (!isRunning(child)) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, STOP_TIMEOUT_MS);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill("SIGTERM");
  });

/** @param {string} path */
const removePath = (path) => {
  owned.delete(path);
  rmSync(path, { force: true, recursive: true });
};

const removeOwned = () => {
  [...owned].forEach(removePath);
};

/** The exit cannot wait: the processes get SIGTERM, then the directories go. */
const onExit = () => {
  [...processes].filter(isRunning).forEach((child) => {
    child.kill("SIGTERM");
  });
  removeOwned();
};

/**
 * Stops the owned processes, removes the directories, then lets the signal
 * end the process as it would have without this handler, unless another
 * handler owns that decision. A second signal while the processes stop
 * ends the process at once. This handler counts the other handlers when the
 * signal arrives: a `once` listener, or one that removes itself while the
 * processes stop, still had the signal.
 * @param {NodeJS.Signals} signal
 */
const onSignal = (signal) => {
  process.removeListener(signal, onSignal);
  const handledElsewhere = process.listenerCount(signal) > 0;
  const finish = () => {
    removeOwned();
    if (!handledElsewhere && process.listenerCount(signal) === 0)
      process.kill(process.pid, signal);
  };
  if (processes.size === 0) {
    finish();
    return;
  }
  void Promise.all([...processes].map(stopProcess)).then(finish);
};

let armed = false;
const arm = () => {
  if (armed) return;
  armed = true;
  process.once("exit", onExit);
  SIGNALS.forEach((signal) => process.on(signal, onSignal));
};

/**
 * Stops `child` before the directories go: on SIGINT or SIGTERM it gets
 * SIGTERM and the removal waits for its exit (SIGKILL after 10 s); on the
 * process exit it gets SIGTERM. A process that exits on its own drops out.
 * @param {OwnedProcess} child
 */
export const ownProcess = (child) => {
  arm();
  processes.add(child);
  child.once("exit", () => {
    processes.delete(child);
  });
};

/**
 * Makes a directory named `prefix` plus six random characters and registers
 * its removal on exit, SIGINT and SIGTERM.
 * @param {string} prefix An absolute path prefix, such as `/tmp/maia-web-`.
 * @returns {{ path: string, remove: () => void }} the directory and its
 *   removal, which is safe to call twice.
 */
export const makeTemporaryDirectory = (prefix) => {
  arm();
  const path = mkdtempSync(prefix);
  owned.add(path);
  return {
    path,
    remove: () => {
      removePath(path);
    },
  };
};

/**
 * Whether a directory made here still waits for its removal on exit.
 * @param {string} path
 */
export const isTemporaryDirectoryOwned = (path) => owned.has(path);

/** @param {string | undefined} folder */
const outsideTemporaryRoot = (folder) =>
  folder !== undefined &&
  isAbsolute(folder) &&
  !`${posix.resolve(folder)}/`.startsWith("/tmp/");

/**
 * Where a test Node's root goes. On Linux it stays out of /tmp: Codex's
 * sandbox mounts /tmp before Maia's denial of the Node's runtime folder, so
 * a Node whose runtime folder or auth file lies there refuses Codex Sessions
 * (`host_read_denial_in_tmp`). The job's `RUNNER_TEMP` comes first, then
 * `XDG_RUNTIME_DIR`, then `~/.cache`: each keeps the Node's socket paths
 * under the 107-byte limit. Other platforms keep the short `/tmp`.
 * @param {NodeJS.ProcessEnv} [environment]
 * @param {NodeJS.Platform} [platform]
 * @returns {string} an absolute folder that exists
 */
export const nodeRootFolder = (
  environment = process.env,
  platform = process.platform,
) => {
  if (platform !== "linux") return "/tmp";
  const folder =
    [environment.RUNNER_TEMP, environment.XDG_RUNTIME_DIR].find(
      outsideTemporaryRoot,
    ) ?? join(homedir(), ".cache");
  mkdirSync(folder, { mode: 0o700, recursive: true });
  return folder;
};
