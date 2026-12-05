import { mkdtempSync, rmSync } from "node:fs";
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
