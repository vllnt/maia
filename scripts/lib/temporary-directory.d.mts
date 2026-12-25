import type { ChildProcess } from "node:child_process";

/**
 * A temporary directory removed on exit, SIGINT and SIGTERM, after the
 * processes it owns (`ownProcess`) stop.
 */
export type TemporaryDirectory = {
  readonly path: string;
  /** Removes the directory now; safe to call twice. */
  readonly remove: () => void;
};

/**
 * Makes a directory named `prefix` plus six random characters and registers
 * its removal on exit, SIGINT and SIGTERM.
 * @param prefix An absolute path prefix, such as `/tmp/maia-web-`.
 * @returns The directory and its removal.
 */
export declare const makeTemporaryDirectory: (
  prefix: string,
) => TemporaryDirectory;

/**
 * Whether a directory made here still waits for its removal on exit.
 * @param path The directory's path.
 * @returns `false` after `remove` and for a directory this module did not make.
 */
export declare const isTemporaryDirectoryOwned: (path: string) => boolean;

/**
 * A folder for a test Node's root that lies outside `/tmp` on Linux, where
 * Codex's sandbox hides `/tmp` before it mounts Maia's read denials: the
 * first of `RUNNER_TEMP` and `XDG_RUNTIME_DIR` that lies outside `/tmp`,
 * else `~/.cache`. Other platforms keep `/tmp`.
 * @param environment The variables to read; `process.env` by default.
 * @param platform The platform; `process.platform` by default.
 * @returns The folder, made private when Maia makes it.
 */
export declare const nodeRootFolder: (
  environment?: NodeJS.ProcessEnv,
  platform?: NodeJS.Platform,
) => string;

/**
 * Stops `child` before the directories go: on SIGINT or SIGTERM it gets
 * SIGTERM and the removal waits for its exit (SIGKILL after 10 s); on the
 * process exit it gets SIGTERM. A process that exits on its own drops out.
 * @param child The process, such as a test Node started to run in a directory.
 */
export declare const ownProcess: (
  child: Pick<ChildProcess, "exitCode" | "kill" | "once" | "signalCode">,
) => void;
