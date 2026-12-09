import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, posix } from "node:path";
import process from "node:process";

/**
 * Temporary directories that go away with the process. Where /tmp is memory,
 * a directory a run leaves behind holds RAM until the host reboots. Its own
 * `remove`, the process exit, SIGINT and SIGTERM each remove a directory
 * made here. A SIGKILL skips every handler; a caller that must survive it
 * sweeps on its next start.
 */

/** @type {Set<string>} */
const owned = new Set();
const SIGNALS = /** @type {const} */ (["SIGINT", "SIGTERM"]);

/** @param {string} path */
const removePath = (path) => {
  owned.delete(path);
  rmSync(path, { force: true, recursive: true });
};

const removeOwned = () => {
  [...owned].forEach(removePath);
};

/**
 * Removes the directories, then lets the signal end the process as it would
 * have without this handler, unless another handler owns that decision.
 * @param {NodeJS.Signals} signal
 */
const onSignal = (signal) => {
  removeOwned();
  process.removeListener(signal, onSignal);
  if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
};

let armed = false;
const arm = () => {
  if (armed) return;
  armed = true;
  process.once("exit", removeOwned);
  SIGNALS.forEach((signal) => process.on(signal, onSignal));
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
